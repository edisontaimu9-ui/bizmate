// Landing page helpers. The page works without this file: the menu is a plain
// <details> element and every link is a normal anchor. This only closes the
// mobile menu after a tap and fills in the footer year.
(function () {
  var menu = document.getElementById("hm-menu");
  if (menu) {
    var close = function () { menu.removeAttribute("open"); };

    // Tapping a link inside the menu closes it.
    menu.addEventListener("click", function (e) {
      var t = e.target;
      if (t && t.closest && t.closest("a")) close();
    });
    // Tapping anywhere else closes it.
    document.addEventListener("click", function (e) {
      if (menu.open && !menu.contains(e.target)) close();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu.open) {
        close();
        var s = menu.querySelector("summary");
        if (s) s.focus();
      }
    });
    // The menu is hidden on wide screens, so make sure it is not left open.
    window.addEventListener("resize", function () {
      if (window.innerWidth >= 900) close();
    });
  }

  var year = document.getElementById("hm-year");
  if (year) year.textContent = String(new Date().getFullYear());
})();
