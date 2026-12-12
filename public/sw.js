// BizMate service worker. Bump VERSION to force an update.
const VERSION = "bizmate-20261212-212343";
const SHELL = ["/offline.html", "/css/style.css", "/css/responsive.css", "/css/landing.css", "/css/home.css?v=1", "/icons/icon-192.png", "/icons/brand/icon-morning.png", "/icons/brand/icon-day.png", "/icons/brand/icon-evening.png", "/icons/brand/icon-night.png", "/js/brand.js?v=1"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Never touch the API, Firebase, Google or other origins.
  if (url.origin !== self.location.origin) return;

  // Pages: network first, offline page on failure.
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
    return;
  }

  // Static assets: stale-while-revalidate.
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req);
      const fresh = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || fresh;
    })
  );
});

// Web Push: the Worker sends an encrypted JSON payload { title, body, url, tag }.
// An empty push (no payload) shows the fixed text.
self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (err) {
    d = {};
  }
  const url = typeof d.url === "string" && d.url.charAt(0) === "/" ? d.url : "/pages/conversations.html";
  e.waitUntil(
    self.registration.showNotification(String(d.title || "BizMate"), {
      body: String(d.body || "A customer is waiting for you."),
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: String(d.tag || "waiting"),
      renotify: true,
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/pages/conversations.html";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.indexOf(self.location.origin) === 0 && "focus" in c) {
          return c.focus().then((w) => (w && w.navigate ? w.navigate(url) : null)).catch(() => self.clients.openWindow(url));
        }
      }
      return self.clients.openWindow(url);
    })
  );
});

// ---- Periodic Background Sync ----
// Chrome wakes the worker now and then (installed app, how often depends on how much the app is used).
// It signs in with the refresh token the page saved (bg-sync.js), looks for chats that need a person and
// new orders, sets the icon badge and shows ONE notification for whatever is new since the app last
// looked. Push stays the fast path; this catches what a missed push left behind.
const SYNC_TAG = "bizmate-check";

function kvOpen() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("bizmate-sync", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kvGet(key) {
  const db = await kvOpen();
  return new Promise((resolve, reject) => {
    const q = db.transaction("kv").objectStore("kv").get(key);
    q.onsuccess = () => { db.close(); resolve(q.result || null); };
    q.onerror = () => { db.close(); reject(q.error); };
  });
}
async function kvPut(key, value) {
  const db = await kvOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    if (value === null) tx.objectStore("kv").delete(key);
    else tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function syncToken(creds) {
  const res = await fetch("https://securetoken.googleapis.com/v1/token?key=" + encodeURIComponent(creds.apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(creds.refreshToken),
  });
  if (res.status === 400 || res.status === 401) {
    // Signed out everywhere, password changed or account removed: stop asking.
    await kvPut("creds", null);
    return null;
  }
  if (!res.ok) throw new Error("token " + res.status);
  const j = await res.json();
  if (j.refresh_token && j.refresh_token !== creds.refreshToken) {
    await kvPut("creds", { ...creds, refreshToken: j.refresh_token });
  }
  return j.id_token || null;
}

async function syncGet(base, path, token) {
  const res = await fetch(base + path, { headers: { Authorization: "Bearer " + token } });
  if (!res.ok) throw new Error(path + " " + res.status);
  return res.json();
}

async function runPeriodicCheck() {
  const creds = await kvGet("creds");
  if (!creds) return;
  const token = await syncToken(creds);
  if (!token) return;

  const list = await syncGet(creds.apiBase, "/api/conversations", token);
  let orders = [];
  try {
    const w = await syncGet(creds.apiBase, "/api/orders/waiting", token);
    orders = w && Array.isArray(w.orders) ? w.orders : [];
  } catch (e) {} // orders not set up: leave them out, same as the bell

  const human = (Array.isArray(list) ? list : []).filter((c) => c.status === "human");
  const chatKeys = human.map((c) => "c:" + c.id + ":" + (c.last_message_at || "-"));
  const orderKeys = orders.map((o) => "o:" + o.id);

  const state = (await kvGet("state")) || { known: [], pending: 0 };
  const known = new Set(state.known);
  const newChats = chatKeys.filter((k) => !known.has(k)).length;
  const newOrders = orderKeys.filter((k) => !known.has(k)).length;
  const fresh = newChats + newOrders;

  // If the app is open and in front, the bell already shows this: do not notify or badge.
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (clients.some((c) => c.visibilityState === "visible")) return;

  await kvPut("state", { known: chatKeys.concat(orderKeys).slice(0, 500), pending: (state.pending || 0) + fresh, at: Date.now() });
  const pending = (state.pending || 0) + fresh;

  if (self.navigator && self.navigator.setAppBadge) {
    try { if (pending > 0) await self.navigator.setAppBadge(pending); else await self.navigator.clearAppBadge(); } catch (e) {}
  }

  if (fresh > 0 && self.Notification && Notification.permission === "granted") {
    const parts = [];
    if (newChats) parts.push(newChats === 1 ? "1 chat needs you" : newChats + " chats need you");
    if (newOrders) parts.push(newOrders === 1 ? "1 new order" : newOrders + " new orders");
    await self.registration.showNotification("BizMate", {
      body: parts.join(" · "),
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: "waiting", // same tag as push, so the two never stack up
      data: { url: newChats || !newOrders ? "/pages/conversations.html" : "/pages/orders.html" },
    });
  }
}

self.addEventListener("periodicsync", (e) => {
  if (e.tag === SYNC_TAG) e.waitUntil(runPeriodicCheck().catch(() => {}));
});
