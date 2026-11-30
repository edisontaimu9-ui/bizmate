// Applies the saved theme (system, light or dark) before the page paints.
(function () {
  var KEY = "bizmate-theme";
  var mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function get() {
    try { return localStorage.getItem(KEY) || "system"; } catch (e) { return "system"; }
  }
  function apply(mode) {
    var dark = mode === "dark" || (mode === "system" && mq && mq.matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  }
  apply(get());
  if (mq && mq.addEventListener) {
    mq.addEventListener("change", function () { if (get() === "system") apply("system"); });
  }
  window.bizmateTheme = {
    get: get,
    set: function (mode) {
      try { localStorage.setItem(KEY, mode); } catch (e) {}
      apply(mode);
    },
  };
})();
