// PWA: register service worker and show an install prompt.
(function () {
  // Time-of-day icon and logo (loaded here so every page gets it).
  if (!document.querySelector('script[src^="/js/brand.js"]')) {
    var bs = document.createElement("script");
    bs.src = "/js/brand.js?v=1";
    document.head.appendChild(bs);
  }
  function showUpdateBar() {
    window.__updateReady = true;
    window.dispatchEvent(new Event("bizmate-update"));
    if (!document.body || document.getElementById("pwa-update") || document.getElementById("bell-btn")) return;
    const bar = document.createElement("div");
    bar.id = "pwa-update";
    bar.setAttribute("role", "status");
    bar.style.cssText =
      "position:fixed;left:12px;right:12px;top:12px;z-index:10000;background:#0f7a6e;color:#fff;" +
      "border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.28);padding:12px 14px;display:flex;" +
      "align-items:center;gap:12px;font-family:inherit;font-size:14px";
    bar.innerHTML =
      '<span style="flex:1">New version ready.</span>' +
      '<button id="pwa-reload" style="background:#fff;color:#0f7a6e;border:0;border-radius:10px;padding:8px 14px;font-weight:600;font-size:14px">Reload</button>';
    document.body.appendChild(bar);
    bar.querySelector("#pwa-reload").onclick = () => location.reload();
  }

  if ("serviceWorker" in navigator) {
    // Show the banner only when an existing worker is replaced, not on first install.
    const hadController = !!navigator.serviceWorker.controller;
    let updateShown = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || updateShown) return;
      updateShown = true;
      showUpdateBar();
    });
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").then((reg) => {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }

  const standalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) return;

  let dismissedAt = 0;
  try { dismissedAt = Number(localStorage.getItem("pwa-dismissed") || 0); } catch (e) {}
  const recentlyDismissed = Date.now() - dismissedAt < 7 * 24 * 3600 * 1000;

  let deferred = null;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);

  function build(text, actionLabel) {
    if (document.getElementById("pwa-banner")) return null;
    const bar = document.createElement("div");
    bar.id = "pwa-banner";
    bar.setAttribute("role", "dialog");
    bar.style.cssText =
      "position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;background:#fff;color:#12312e;" +
      "border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.28);padding:14px 16px;display:flex;" +
      "align-items:center;gap:12px;font-family:inherit;font-size:14px";
    bar.innerHTML =
      '<img src="' + ((window.bizmateBrand && window.bizmateBrand.icon) || "/icons/icon-192.png") + '" alt="" width="40" height="40" style="border-radius:10px;flex:none">' +
      '<div style="flex:1;min-width:0"><strong style="display:block;font-size:15px">Install BizMate</strong>' +
      '<span style="opacity:.75">' + text + "</span></div>" +
      (actionLabel
        ? '<button id="pwa-install" style="background:#0f7a6e;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:600;font-size:14px">' + actionLabel + "</button>"
        : "") +
      '<button id="pwa-close" aria-label="Dismiss" style="background:none;border:0;font-size:22px;line-height:1;color:#6b7573;padding:4px 6px">&times;</button>';
    document.body.appendChild(bar);
    bar.querySelector("#pwa-close").onclick = () => {
      try { localStorage.setItem("pwa-dismissed", String(Date.now())); } catch (e) {}
      bar.remove();
    };
    return bar;
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e; window.__pwaDeferred = e;
    if (recentlyDismissed) return;
    const bar = build("Add it to your home screen for quick access.", "Install");
    if (!bar) return;
    bar.querySelector("#pwa-install").onclick = async () => {
      bar.remove();
      deferred.prompt();
      await deferred.userChoice.catch(() => {});
      deferred = null;
    };
  });

  window.addEventListener("appinstalled", () => {
    const b = document.getElementById("pwa-banner");
    if (b) b.remove();
  });

  // Android: in-app browsers (Claude, Telegram, WhatsApp...) and Chrome custom tabs
  // never fire beforeinstallprompt. If it has not fired shortly after load,
  // offer to open the page in real Chrome, where the install prompt works.
  const isAndroid = /android/i.test(navigator.userAgent);
  if (isAndroid && !recentlyDismissed) {
    window.addEventListener("load", () => {
      setTimeout(() => {
        if (deferred || document.getElementById("pwa-banner")) return;
        const bar = build("Open in Chrome to install the app.", "Open Chrome");
        if (!bar) return;
        bar.querySelector("#pwa-install").onclick = () => {
          const u = new URL(location.href);
          const intent =
            "intent://" + u.host + u.pathname + u.search +
            "#Intent;scheme=https;package=com.android.chrome;" +
            "S.browser_fallback_url=" + encodeURIComponent(location.href) + ";end";
          location.href = intent;
        };
      }, 3000);
    });
  }

  // iOS Safari has no install event: show manual instructions.
  if (isIos && !recentlyDismissed) {
    window.addEventListener("load", () => {
      setTimeout(() => build("Tap Share, then Add to Home Screen.", ""), 2500);
    });
  }
})();
