// Periodic Background Sync, page side. The service worker (sw.js) wakes up now and then while the
// app is closed, checks for chats and orders that need attention, sets the icon badge and shows a
// notification. It cannot use Firebase, so the page hands it the sign-in refresh token here.
// Browsers that lack Periodic Sync (iOS, Firefox, desktop Safari) simply skip all of this.
import { firebaseConfig, API_BASE_URL } from "./firebase-config.js";

const TAG = "bizmate-check";
const MIN_INTERVAL = 15 * 60 * 1000; // a request, not a promise: Chrome picks the real interval
const DB = "bizmate-sync";
const STORE = "kv";

const OUTBOX = "outbox";
const SYNC_OUTBOX_TAG = "bizmate-outbox";

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2); // same upgrade code lives in sw.js
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { autoIncrement: true });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function put(key, value) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    if (value === null) tx.objectStore(STORE).delete(key);
    else tx.objectStore(STORE).put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

// The worker can act for the app in the background (needs the sign-in token and IndexedDB).
export function syncSupported() {
  return "serviceWorker" in navigator && typeof indexedDB !== "undefined";
}
export function periodicSupported() {
  return syncSupported() && "periodicSync" in ServiceWorkerRegistration.prototype;
}

let lastToken = "";
// Called after every signed-in request. Cheap: only writes when the token changes.
export async function saveSyncCreds(user) {
  try {
    if (!syncSupported() || !user || !user.refreshToken || user.refreshToken === lastToken) return;
    lastToken = user.refreshToken;
    await put("creds", { refreshToken: user.refreshToken, apiKey: firebaseConfig.apiKey, apiBase: API_BASE_URL });
    await registerPeriodicSync();
    flushOutbox(); // anything saved while offline goes out now that we are signed in and online
  } catch (e) {}
}

export async function registerPeriodicSync() {
  try {
    if (!periodicSupported()) return false;
    const reg = await navigator.serviceWorker.ready;
    if (navigator.permissions && navigator.permissions.query) {
      const p = await navigator.permissions.query({ name: "periodic-background-sync" }).catch(() => null);
      if (p && p.state === "denied") return false;
    }
    const tags = await reg.periodicSync.getTags();
    if (!tags.includes(TAG)) await reg.periodicSync.register(TAG, { minInterval: MIN_INTERVAL });
    return true;
  } catch (e) {
    return false;
  }
}

// Sign-out: forget the token and stop the background checks.
export async function clearSyncCreds() {
  lastToken = "";
  try {
    await put("creds", null);
    await put("state", null);
    await clearOutbox();
    if (periodicSupported()) {
      const reg = await navigator.serviceWorker.ready;
      await reg.periodicSync.unregister(TAG);
    }
    if (navigator.clearAppBadge) await navigator.clearAppBadge();
  } catch (e) {}
}

// The page tells the worker what it already shows, so the worker only announces what is new.
// keys: ids of every human chat and waiting order on screen. n: the bell number.
export async function reportSeen(keys, n) {
  try {
    if (!syncSupported()) return;
    await put("state", { known: keys.slice(0, 500), pending: 0, at: Date.now() });
    if (navigator.setAppBadge) {
      if (n > 0) await navigator.setAppBadge(n);
      else await navigator.clearAppBadge();
    }
  } catch (e) {}
}

// ---------- Background Sync: changes made while offline ----------
// Only small, safe edits are queued (see RULES). Everything else still shows the plain
// "no connection" message, because sending it late could do harm (payments, deletes, imports).
const HOUR = 3600 * 1000;
const RULES = [
  // A typed reply to a customer is only worth sending soon; a media message needs the network to upload first.
  { re: /^\/api\/conversations\/[^/]+\/messages$/, methods: ["POST"], maxAge: HOUR / 2, ok: (b) => !!(b && b.text && !b.mediaUrl) },
  { re: /^\/api\/conversations\/[^/]+\/notes$/, methods: ["POST"] },
  { re: /^\/api\/conversations\/[^/]+\/reminders\/[^/]+\/done$/, methods: ["POST"] },
  { re: /^\/api\/conversations\/[^/]+\/(keep-human|assignment)$/, methods: ["PATCH"] },
  { re: /^\/api\/conversations\/[^/]+$/, methods: ["PATCH"] },
  { re: /^\/api\/(orders|appointments|contacts|products|knowledge|saved-replies)\/[^/]+$/, methods: ["PATCH"] },
];

function ruleFor(path, method, body) {
  const clean = String(path).split("?")[0];
  for (const r of RULES) {
    if (r.methods.includes(method) && r.re.test(clean) && (!r.ok || r.ok(body))) return r;
  }
  return null;
}

// Returns true when the request was saved for later.
export async function queueWrite(path, method, body) {
  try {
    if (!syncSupported()) return false;
    const rule = ruleFor(path, method, body);
    if (!rule) return false;
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX, "readwrite");
      tx.objectStore(OUTBOX).add({ path, method, body: body ? JSON.stringify(body) : null, at: Date.now(), maxAge: rule.maxAge || 24 * HOUR });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    const reg = await navigator.serviceWorker.ready;
    if (reg.sync) await reg.sync.register(SYNC_OUTBOX_TAG).catch(() => {});
    return true;
  } catch (e) {
    return false;
  }
}

async function clearOutbox() {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(OUTBOX, "readwrite");
      tx.objectStore(OUTBOX).clear();
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    db.close();
  } catch (e) {}
}

// Ask the worker to send the queue now (used when the phone comes back online, and for
// browsers that have no SyncManager).
export async function flushOutbox() {
  try {
    if (!syncSupported() || navigator.onLine === false) return;
    const reg = await navigator.serviceWorker.ready;
    if (reg.active) reg.active.postMessage({ type: "flush-outbox" });
  } catch (e) {}
}

// ---------- the worker reports back ----------
function toast(text, withRefresh) {
  const old = document.getElementById("bizmate-toast");
  if (old) old.remove();
  const t = document.createElement("div");
  t.id = "bizmate-toast";
  t.setAttribute("role", "status");
  t.style.cssText =
    "position:fixed;left:12px;right:12px;bottom:12px;z-index:10001;background:#0f7a6e;color:#fff;border-radius:14px;" +
    "box-shadow:0 8px 30px rgba(0,0,0,.28);padding:12px 14px;display:flex;align-items:center;gap:12px;font-family:inherit;font-size:14px";
  const span = document.createElement("span");
  span.style.flex = "1";
  span.textContent = text;
  t.appendChild(span);
  if (withRefresh) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Refresh";
    b.style.cssText = "background:#fff;color:#0f7a6e;border:0;border-radius:10px;padding:8px 14px;font-weight:600;font-size:14px;width:auto;height:auto;margin:0";
    b.onclick = () => location.reload();
    t.appendChild(b);
  }
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 9000);
}

if (syncSupported()) {
  navigator.serviceWorker.addEventListener("message", (e) => {
    const d = e.data || {};
    if (d.type !== "outbox") return;
    window.dispatchEvent(new CustomEvent("bizmate-outbox", { detail: d }));
    if (!document.body) return;
    if (d.sent) toast(d.sent === 1 ? "Back online. 1 saved change was sent." : "Back online. " + d.sent + " saved changes were sent.", true);
    else if (d.dropped) toast("A saved change could not be sent.", false);
  });
  window.addEventListener("online", flushOutbox);
}
