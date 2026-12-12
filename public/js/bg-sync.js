// Periodic Background Sync, page side. The service worker (sw.js) wakes up now and then while the
// app is closed, checks for chats and orders that need attention, sets the icon badge and shows a
// notification. It cannot use Firebase, so the page hands it the sign-in refresh token here.
// Browsers that lack Periodic Sync (iOS, Firefox, desktop Safari) simply skip all of this.
import { firebaseConfig, API_BASE_URL } from "./firebase-config.js";

const TAG = "bizmate-check";
const MIN_INTERVAL = 15 * 60 * 1000; // a request, not a promise: Chrome picks the real interval
const DB = "bizmate-sync";
const STORE = "kv";

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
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

export function syncSupported() {
  return "serviceWorker" in navigator && "periodicSync" in ServiceWorkerRegistration.prototype && typeof indexedDB !== "undefined";
}

let lastToken = "";
// Called after every signed-in request. Cheap: only writes when the token changes.
export async function saveSyncCreds(user) {
  try {
    if (!syncSupported() || !user || !user.refreshToken || user.refreshToken === lastToken) return;
    lastToken = user.refreshToken;
    await put("creds", { refreshToken: user.refreshToken, apiKey: firebaseConfig.apiKey, apiBase: API_BASE_URL });
    await registerPeriodicSync();
  } catch (e) {}
}

export async function registerPeriodicSync() {
  try {
    if (!syncSupported()) return false;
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
    if (syncSupported()) {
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
