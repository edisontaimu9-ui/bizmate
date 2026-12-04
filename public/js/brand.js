// BizMate brand: the app icon and logo change with the time of day.
// morning 5-11 = white, day 11-17 = blue, evening 17-21 = round, night 21-5 = navy.
// Optional override: localStorage "bizmate-brand" = morning | day | evening | night.
(function () {
  var ICONS = {
    morning: "/icons/brand/icon-morning.png",
    day: "/icons/brand/icon-day.png",
    evening: "/icons/brand/icon-evening.png",
    night: "/icons/brand/icon-night.png",
  };

  function pick() {
    var forced = null;
    try { forced = localStorage.getItem("bizmate-brand"); } catch (e) {}
    if (forced && ICONS[forced]) return forced;
    var h = new Date().getHours();
    if (h >= 5 && h < 11) return "morning";
    if (h >= 11 && h < 17) return "day";
    if (h >= 17 && h < 21) return "evening";
    return "night";
  }

  function img(src, size) {
    var i = document.createElement("img");
    i.src = src;
    i.alt = "";
    i.width = size;
    i.height = size;
    i.className = "brand-logo";
    i.style.cssText = "width:" + size + "px;height:" + size + "px;border-radius:" + Math.round(size * 0.24) + "px;flex:none;vertical-align:middle";
    return i;
  }

  function setLink(rel, href, extra) {
    var l = document.querySelector('link[rel="' + rel + '"]');
    if (!l) {
      l = document.createElement("link");
      l.rel = rel;
      document.head.appendChild(l);
    }
    l.href = href;
    if (extra) l.type = extra;
  }

  function apply() {
    var name = pick();
    var src = ICONS[name];
    window.bizmateBrand = { name: name, icon: src };
    if (document.documentElement.getAttribute("data-brand") === name) return;
    document.documentElement.setAttribute("data-brand", name);

    setLink("icon", src, "image/png");
    setLink("apple-touch-icon", src);

    var hero = document.querySelector(".hero-logo");
    if (hero) {
      hero.textContent = "";
      hero.appendChild(img(src, 72));
    }

    var brands = document.querySelectorAll(".brand");
    for (var k = 0; k < brands.length; k++) {
      var b = brands[k];
      if (b.textContent.trim() !== "BizMate") continue;
      var old = b.querySelector(".brand-logo");
      if (old) { old.src = src; continue; }
      b.style.display = "inline-flex";
      b.style.alignItems = "center";
      b.style.gap = "8px";
      b.insertBefore(img(src, 26), b.firstChild);
    }

    var banner = document.querySelector("#pwa-banner img");
    if (banner) banner.src = src;
  }

  function start() {
    apply();
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) apply();
    });
    setInterval(apply, 10 * 60 * 1000);
  }

  window.bizmateBrand = { name: pick(), icon: ICONS[pick()] };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
