// Notification bell in the top nav: chats waiting for the owner, plus "new version ready".
import { apiFetch } from "./api.js";
import { reportSeen } from "./bg-sync.js";

(function () {
  const nav = document.querySelector(".topnav");
  if (!nav || document.getElementById("bell-btn")) return;

  const BELL_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';

  if (!document.getElementById("bell-style")) {
    const st = document.createElement("style");
    st.id = "bell-style";
    st.textContent =
      ".bell-wrap{position:relative;order:99;margin-left:auto;display:flex;align-items:center}" +
      "@media (max-width:820px){.bell-wrap{order:0;margin-left:0;margin-right:8px}}" +
      ".bell-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin:0;padding:0;background:transparent;color:var(--teal-dark);border:1px solid var(--border);border-radius:8px;cursor:pointer}" +
      ".bell-btn:hover{background:#eef6f4}" +
      ".bell-badge{position:absolute;top:-6px;right:-6px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#c0392b;color:#fff;font-size:11px;font-weight:700;line-height:18px;text-align:center;box-sizing:border-box}" +
      ".bell-dot{position:absolute;bottom:6px;right:6px;width:10px;height:10px;border-radius:50%;background:#f39c12;border:2px solid var(--bg)}" +
      ".bell-panel{position:fixed;left:12px;right:12px;max-width:420px;margin-left:auto;max-height:60vh;overflow:auto;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.28);z-index:10001;padding:6px}" +
      ".bell-panel[hidden]{display:none}" +
      ".bell-head{font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);padding:10px 10px 6px}" +
      ".bell-row{display:block;padding:10px;border-radius:10px;color:var(--text);text-decoration:none}" +
      ".bell-row:hover{background:#eef6f4}" +
      ".bell-name{font-weight:600;font-size:15px}" +
      ".bell-prev{font-size:13px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".bell-empty{padding:12px 10px;font-size:14px;color:var(--muted)}" +
      ".bell-update{display:flex;align-items:center;gap:10px;padding:10px;background:#0f7a6e;color:#fff;border-radius:10px;margin-bottom:6px;font-size:14px}" +
      ".bell-alert .bell-prev{white-space:normal}" +
      ".bell-clear{display:block;margin:4px 10px 10px;padding:8px 12px;background:transparent;color:var(--teal-dark);border:1px solid var(--border);border-radius:8px;font-size:14px;width:auto}" +
      ".bell-update span{flex:1}" +
      ".bell-update button{background:#fff;color:#0f7a6e;border:0;border-radius:8px;padding:8px 12px;font-weight:600;font-size:14px;margin:0;width:auto}";
    document.head.appendChild(st);
  }

  const wrap = document.createElement("div");
  wrap.className = "bell-wrap";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "bell-btn";
  btn.className = "bell-btn";
  btn.setAttribute("aria-label", "Notifications");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = BELL_SVG;
  const badge = document.createElement("span");
  badge.className = "bell-badge";
  badge.hidden = true;
  const dot = document.createElement("span");
  dot.className = "bell-dot";
  dot.hidden = true;
  btn.appendChild(badge);
  btn.appendChild(dot);
  wrap.appendChild(btn);
  nav.insertBefore(wrap, nav.querySelector(".nav-toggle") || nav.children[1] || null);

  // The panel lives in <body>, not in the nav, so the nav's link styles do not apply to it.
  const panel = document.createElement("div");
  panel.className = "bell-panel";
  panel.hidden = true;
  document.body.appendChild(panel);

  let waiting = [];
  let newOrders = { count: 0, orders: [] }; // F4: orders in status New (an agent: only theirs)
  let alertsAll = [];
  let alertsErr = "";
  let updateReady = !!window.__updateReady;
  let loadedAt = 0;
  let loading = false;
  let failed = false;
  let tries = 0;

  // A chat is "read" once it is opened. It shows in the bell again when a newer message arrives.
  const SEEN_KEY = "bizmate-seen";
  const openId = /conversation\.html$/.test(location.pathname)
    ? new URLSearchParams(location.search).get("id")
    : null;
  let human = [];
  function readSeen() {
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) || "{}") || {}; } catch (e) { return {}; }
  }
  function writeSeen(map) {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(map)); } catch (e) {}
  }
  function stamp(c) { return c.last_message_at || "-"; }
  let seen = readSeen();

  // Problems (failed sends) are cleared per device with the Clear button.
  const ALERT_KEY = "bizmate-alerts-cleared";
  function clearedAt() {
    try { return Number(localStorage.getItem(ALERT_KEY)) || 0; } catch (e) { return 0; }
  }
  function visibleAlerts() {
    const cut = clearedAt();
    return alertsAll.filter((a) => (Date.parse(a.at) || 0) > cut);
  }

  function render() {
    const n = waiting.length + visibleAlerts().length + newOrders.count;
    if (loadedAt) {
      // Everything on screen now is "known" to the background check, which only announces new things.
      reportSeen(human.map((c) => "c:" + c.id + ":" + stamp(c)).concat(newOrders.orders.map((o) => "o:" + o.id)), n);
    }
    badge.hidden = n === 0;
    badge.textContent = n > 99 ? "99+" : String(n);
    dot.hidden = !updateReady;
    btn.setAttribute("aria-label", "Notifications" + (n ? ", " + n + " waiting" : ""));
    if (panel.hidden) return;

    panel.textContent = "";
    if (updateReady) {
      const row = document.createElement("div");
      row.className = "bell-update";
      const msg = document.createElement("span");
      msg.textContent = "New version ready.";
      const reload = document.createElement("button");
      reload.type = "button";
      reload.textContent = "Reload";
      reload.addEventListener("click", () => location.reload());
      row.appendChild(msg);
      row.appendChild(reload);
      panel.appendChild(row);
    }

    const problems = visibleAlerts();
    if (problems.length) {
      const ph = document.createElement("div");
      ph.className = "bell-head";
      ph.textContent = "Problems, last 7 days";
      panel.appendChild(ph);
      for (const p of problems) {
        const a = document.createElement("a");
        a.className = "bell-row bell-alert";
        a.href = p.href === "sequences.html" || p.href === "whatsapp.html" ? p.href : "templates.html";
        const t = document.createElement("div");
        t.className = "bell-name";
        t.textContent = p.title;
        const d = document.createElement("div");
        d.className = "bell-prev";
        d.textContent = p.detail;
        a.appendChild(t);
        a.appendChild(d);
        panel.appendChild(a);
      }
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "bell-clear";
      clear.textContent = "Clear problems";
      clear.addEventListener("click", () => {
        const newest = Math.max(Date.now(), ...problems.map((p) => Date.parse(p.at) || 0));
        try { localStorage.setItem(ALERT_KEY, String(newest)); } catch (e) {}
        render();
      });
      panel.appendChild(clear);
    }

    if (alertsErr || !problems.length) {
      const note = document.createElement("div");
      note.className = "bell-empty";
      note.textContent = alertsErr
        ? "Problems could not load: " + alertsErr
        : "No problems in the last 7 days.";
      panel.appendChild(note);
    }

    if (newOrders.count > 0) {
      const oh = document.createElement("div");
      oh.className = "bell-head";
      oh.textContent = "New orders";
      panel.appendChild(oh);
      for (const o of newOrders.orders) {
        const a = document.createElement("a");
        a.className = "bell-row";
        a.href = "orders.html";
        const t = document.createElement("div");
        t.className = "bell-name";
        t.textContent = "#" + o.order_no + " " + (o.customer_name || "Customer");
        const d = document.createElement("div");
        d.className = "bell-prev";
        d.textContent = (o.currency || "MWK") + " " + Number(o.total || 0).toLocaleString("en-GB", { maximumFractionDigits: 2 });
        a.appendChild(t);
        a.appendChild(d);
        panel.appendChild(a);
      }
      if (newOrders.count > newOrders.orders.length) {
        const more = document.createElement("div");
        more.className = "bell-empty";
        more.textContent = "and " + (newOrders.count - newOrders.orders.length) + " more on the Orders page.";
        panel.appendChild(more);
      }
    }

    const head = document.createElement("div");
    head.className = "bell-head";
    head.textContent = "Waiting for you";
    panel.appendChild(head);

    if (waiting.length === 0) {
      const empty = document.createElement("div");
      empty.className = "bell-empty";
      empty.textContent = failed ? "Could not load chats." : "No chats waiting.";
      panel.appendChild(empty);
      return;
    }
    for (const c of waiting) {
      const a = document.createElement("a");
      a.className = "bell-row";
      a.href = "conversation.html?id=" + encodeURIComponent(c.id);
      a.addEventListener("click", () => {
        seen[c.id] = stamp(c);
        writeSeen(seen);
      });
      const name = document.createElement("div");
      name.className = "bell-name";
      name.textContent = (c.customer && (c.customer.name || c.customer.whatsapp_number)) || "Unknown customer";
      const prev = document.createElement("div");
      prev.className = "bell-prev";
      prev.textContent = c.last_message_preview || "";
      a.appendChild(name);
      a.appendChild(prev);
      panel.appendChild(a);
    }
  }

  async function load(force) {
    if (loading) return;
    if (!force && Date.now() - loadedAt < 30000) return;
    loading = true;
    try {
      const list = await apiFetch("/api/conversations");
      try {
        const al = await apiFetch("/api/alerts");
        alertsAll = al && Array.isArray(al.alerts) ? al.alerts : [];
        alertsErr = "";
      } catch (e) {
        alertsAll = [];
        alertsErr = (e && e.message) || "unknown error";
      }
      // F4: new orders. Any problem here (orders not set up yet) just leaves the section out.
      try {
        const w = await apiFetch("/api/orders/waiting");
        newOrders = w && Array.isArray(w.orders) ? { count: Number(w.count) || 0, orders: w.orders } : { count: 0, orders: [] };
      } catch (e) {
        newOrders = { count: 0, orders: [] };
      }
      human = (Array.isArray(list) ? list : []).filter((c) => c.status === "human");
      seen = readSeen();
      const keep = {};
      for (const c of human) {
        if (String(c.id) === openId) seen[c.id] = stamp(c);
        if (seen[c.id] !== undefined) keep[c.id] = seen[c.id];
      }
      writeSeen(keep);
      seen = keep;
      waiting = human.filter((c) => seen[c.id] !== stamp(c));
      failed = false;
      loadedAt = Date.now();
      tries = 0;
    } catch (err) {
      failed = true;
      // Firebase may still be starting up: retry a few times.
      if (tries < 5) {
        tries++;
        setTimeout(() => load(true), 1500);
      }
    } finally {
      loading = false;
      render();
    }
  }

  function setOpen(open) {
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) {
      panel.style.top = Math.round(nav.getBoundingClientRect().bottom + 6) + "px";
      render();
      load(Date.now() - loadedAt > 10000);
    }
  }

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(panel.hidden);
  });
  document.addEventListener("click", (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !wrap.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setOpen(false);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") load(false);
  });
  window.addEventListener("bizmate-update", () => {
    updateReady = true;
    render();
  });

  render();
  load(true);
})();
/* refresh */
