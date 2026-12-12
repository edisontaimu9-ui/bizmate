// Mobile menu toggle for the top nav. The button is hidden by CSS on wide screens.
(function () {
  var nav = document.querySelector(".topnav");
  if (!nav) return;

  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = "nav-toggle";
  btn.setAttribute("aria-label", "Menu");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = "&#9776;";
  nav.insertBefore(btn, nav.children[1] || null);

  // "More below" pill: shown while the open menu has links further down.
  var more = document.createElement("div");
  more.className = "nav-more";
  more.innerHTML = '<button type="button" aria-label="Scroll the menu down"><span>More</span><span class="chev">&#8595;</span></button>';
  document.body.appendChild(more);
  more.querySelector("button").addEventListener("click", function (e) {
    e.stopPropagation();
    nav.scrollBy({ top: Math.round(nav.clientHeight * 0.6), behavior: "smooth" });
  });

  function updateMore() {
    var isOpen = nav.classList.contains("open") && window.innerWidth <= 820;
    var left = nav.scrollHeight - nav.scrollTop - nav.clientHeight;
    more.classList.toggle("show", isOpen && left > 24);
  }
  nav.addEventListener("scroll", updateMore, { passive: true });

  function setOpen(open) {
    nav.classList.toggle("open", open);
    document.documentElement.classList.toggle("nav-open", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.innerHTML = open ? "&#10005;" : "&#9776;";
    if (open) {
      var cur = nav.querySelector("a.active");
      if (cur) cur.scrollIntoView({ block: "nearest" });
    } else {
      nav.scrollTop = 0;
    }
    updateMore();
    // Links can be shown or hidden by role a moment after opening, so check again.
    setTimeout(updateMore, 300);
  }

  btn.addEventListener("click", function (e) {
    e.stopPropagation();
    setOpen(!nav.classList.contains("open"));
  });
  document.addEventListener("click", function (e) {
    if (!nav.contains(e.target) && !more.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") setOpen(false);
  });
  window.addEventListener("resize", function () {
    if (window.innerWidth > 820) setOpen(false);
    else updateMore();
  });
})();

// Role-aware menu (C5). The server is the real gate: every route checks the
// role. This only hides what a person cannot use and sends an agent to the
// pages that are theirs. The role is cached for a minute so the menu does not
// flash; a fresh answer from GET /api/business always wins.
(function () {
  var KEY = "bizmate_role";
  var AT = "bizmate_role_at";
  var AGENT_PAGES = ["conversations.html", "conversation.html", "me.html", "settings.html", "orders.html"]; // F4: orders.html shows an agent only the orders assigned to them
  var page = (location.pathname.split("/").pop() || "");
  var nav = document.querySelector(".topnav");
  if (!nav) return;

  function read(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function write(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // F1: the Orders menu link is added here so the 20 page menus do not each need an edit.
  // It sits after Appointments. Pages that already list it (the Orders page) are left alone.
  if (!nav.querySelector('a[href="orders.html"]')) {
    var ordersLink = document.createElement("a");
    ordersLink.href = "orders.html";
    ordersLink.textContent = "Orders";
    var after = nav.querySelector('a[href="appointments.html"]');
    if (after && after.nextSibling) nav.insertBefore(ordersLink, after.nextSibling);
    else nav.appendChild(ordersLink);
  }

  // F9: the Sales link, after Orders. Agents never see it (it is not in AGENT_PAGES) and the API refuses them anyway.
  if (!nav.querySelector('a[href="sales.html"]')) {
    var salesLink = document.createElement("a");
    salesLink.href = "sales.html";
    salesLink.textContent = "Sales";
    var afterOrders = nav.querySelector('a[href="orders.html"]');
    if (afterOrders && afterOrders.nextSibling) nav.insertBefore(salesLink, afterOrders.nextSibling);
    else nav.appendChild(salesLink);
  }

  // I6: the Integrations link, after WhatsApp. Agents never see it (not in AGENT_PAGES) and the API refuses them anyway.
  if (!nav.querySelector('a[href="integrations.html"]')) {
    var igLink = document.createElement("a");
    igLink.href = "integrations.html";
    igLink.textContent = "Integrations";
    var afterWa = nav.querySelector('a[href="whatsapp.html"]');
    if (afterWa && afterWa.nextSibling) nav.insertBefore(igLink, afterWa.nextSibling);
    else nav.appendChild(igLink);
  }

  var teamLink = null;
  function apply(role, fresh) {
    // Hide with display:none and put back with "" so a later, different role
    // (another person on the same phone) gets the full menu again.
    var links = nav.querySelectorAll("a");
    for (var i = 0; i < links.length; i++) {
      if (links[i] === teamLink) continue;
      var href = (links[i].getAttribute("href") || "").split("?")[0];
      var show = true;
      if (role === "agent" && AGENT_PAGES.indexOf(href) < 0) show = false;
      if (role === "manager" && href === "whatsapp.html") show = false;
      links[i].style.display = show ? "" : "none";
    }
    var isTeam = role === "owner" || role === "manager";
    if (!teamLink) {
      teamLink = nav.querySelector('a[href="team.html"]');
      if (!teamLink && isTeam) {
        teamLink = document.createElement("a");
        teamLink.href = "team.html";
        teamLink.textContent = "Team";
        nav.insertBefore(teamLink, nav.querySelector('a[href="me.html"]') || null);
      }
    }
    if (teamLink) teamLink.style.display = isTeam ? "" : "none";
    var mo = document.querySelectorAll("[data-manager-only]");
    for (var j = 0; j < mo.length; j++) mo[j].style.display = role === "agent" ? "none" : "";
    var oo = document.querySelectorAll("[data-owner-only]");
    for (var k = 0; k < oo.length; k++) oo[k].style.display = role === "owner" ? "" : "none";
    // Only a fresh answer may move someone off a page, never the cached one.
    if (fresh && role === "agent" && page && AGENT_PAGES.indexOf(page) < 0) {
      location.replace("conversations.html");
    }
  }

  var cached = read(KEY);
  if (cached) apply(cached, false);

  var age = Date.now() - Number(read(AT) || 0);
  function refresh() {
    import("./api.js").then(function (m) { return m.apiFetch("/api/business"); }).then(function (b) {
      if (b && b.role) {
        write(KEY, b.role);
        write(AT, String(Date.now()));
        apply(b.role, true);
      }
    }).catch(function () {});
  }
  if (document.readyState === "complete") refresh();
  else window.addEventListener("load", refresh);
})();
