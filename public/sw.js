// BizMate service worker. Bump VERSION to force an update.
const VERSION = "bizmate-20261209-070513";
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
