// E2: the chat page shown inside the widget iframe (GET /widget/:key). It is served by the Worker
// so each business can get its own frame-ancestors header (only the sites it listed may embed it).
// The page talks to /api/widget/:key/* on the same origin, so no CORS is involved.
// NOTE for editing: this file is one template literal. The client script below must not contain
// backticks, ${ or backslashes.

const CSS = `
:root{--c:#0f7a6e}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1c2526;background:#fff}
#app{display:flex;flex-direction:column;height:100%}
header{background:var(--c);color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}
header b{font-size:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#x{background:none;border:0;color:#fff;font-size:24px;line-height:1;cursor:pointer;padding:2px 8px}
section{display:none;flex:1;min-height:0;flex-direction:column}
section.on{display:flex}
#list{flex:1;overflow-y:auto;padding:12px;background:#f4f6f6}
.m{max-width:84%;margin:0 0 8px;padding:8px 11px;border-radius:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.m.visitor{margin-left:auto;background:var(--c);color:#fff;border-bottom-right-radius:4px}
.m.bot,.m.staff,.m.greet{background:#fff;border:1px solid #e1e6e6;border-bottom-left-radius:4px}
.m.pending{opacity:.6}
.m.failed{outline:2px solid #d93025;cursor:pointer}
.m img{max-width:100%;border-radius:8px;display:block;margin-top:4px}
.m a{color:inherit}
#chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
#chips button{background:#fff;color:var(--c);border:1px solid var(--c);border-radius:16px;padding:6px 12px;font:inherit;cursor:pointer;max-width:100%;overflow-wrap:anywhere;text-align:left}
#chips button:disabled{opacity:.5;cursor:default}
.note{font-size:12px;color:#5b6767;text-align:center;margin:6px 0 10px}
#send{display:flex;gap:8px;padding:10px;border-top:1px solid #e1e6e6;background:#fff}
textarea,input{font:inherit;border:1px solid #cfd8d8;border-radius:10px;padding:9px 10px;width:100%}
#send textarea{flex:1;resize:none;max-height:96px}
button.go{background:var(--c);color:#fff;border:0;border-radius:10px;padding:10px 16px;font:inherit;cursor:pointer}
button.go:disabled{opacity:.5;cursor:default}
button.link{background:none;border:0;color:#5b6767;text-decoration:underline;cursor:pointer;font:inherit;padding:8px}
.pad{padding:16px;overflow-y:auto}
.pad p{margin:0 0 12px}
.pad label{display:block;font-size:13px;color:#5b6767;margin:10px 0 4px}
.err{color:#d93025;font-size:13px;min-height:18px;margin-top:8px}
`;

const BODY = `
<div id="app">
  <header><b id="title">Chat with us</b><button id="x" type="button" aria-label="Close chat">&times;</button></header>
  <section id="s-load" class="on"><div class="pad"><p class="note">Loading...</p></div></section>
  <section id="s-ask"><div class="pad">
    <p id="ask-hi"></p>
    <label for="a-name">Your name (optional)</label><input id="a-name" maxlength="60" autocomplete="name">
    <label for="a-contact">Phone or email (optional)</label><input id="a-contact" maxlength="120" autocomplete="email">
    <p style="margin-top:14px"><button class="go" id="a-go" type="button">Start chat</button> <button class="link" id="a-skip" type="button">Skip</button></p>
  </div></section>
  <section id="s-offline"><div class="pad">
    <p id="off-msg"></p>
    <label for="o-name">Your name (optional)</label><input id="o-name" maxlength="60" autocomplete="name">
    <label for="o-contact">Phone or email</label><input id="o-contact" maxlength="120" autocomplete="email">
    <label for="o-text">Your message</label><textarea id="o-text" rows="4" maxlength="1000"></textarea>
    <p style="margin-top:12px"><button class="go" id="o-go" type="button">Send message</button></p>
    <div class="err" id="o-err" role="alert"></div>
  </div></section>
  <section id="s-chat">
    <div id="list" aria-live="polite"></div>
    <form id="send" autocomplete="off"><textarea id="msg" rows="1" maxlength="1000" placeholder="Type a message" aria-label="Message"></textarea><button class="go" id="go" type="submit">Send</button></form>
  </section>
</div>
`;

const SCRIPT = `
(function () {
  var KEY = __KEY__;
  var API = "/api/widget/" + KEY;
  var embedded = window.parent !== window;
  var visitor = "", cfg = null, started = false, source = null;
  var seen = {}, last = "", unread = 0, isOpen = !embedded, pollT = null, lastActive = Date.now();
  var status = "", contact = { name: "", contact: "" }, noted = false, newest = null, tapLabel = null;
  function $(id) { return document.getElementById(id); }
  function post(type, data) {
    if (!embedded) return;
    var m = { bizmate: true, type: type };
    for (var k in (data || {})) m[k] = data[k];
    window.parent.postMessage(m, "*");
  }
  function rid() {
    var a = new Uint8Array(12), s = "m";
    crypto.getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += (a[i] + 256).toString(16).slice(1);
    return s;
  }
  function api(method, path, body) {
    return fetch(API + path, { method: method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || "Request failed"); e.status = r.status; throw e; } return d; }); });
  }
  function show(id) {
    var all = document.querySelectorAll("section");
    for (var i = 0; i < all.length; i++) all[i].className = all[i].id === id ? "on" : "";
  }
  function scroll() { var l = $("list"); l.scrollTop = l.scrollHeight; }
  function bubble(cls, text) {
    var d = document.createElement("div");
    d.className = "m " + cls;
    d.textContent = text;
    $("list").appendChild(d);
    return d;
  }
  function addMessage(m) {
    if (seen[m.id]) return false;
    seen[m.id] = true;
    if (!last || m.at > last) last = m.at;
    newest = m;
    clearChips();
    var txt = m.text;
    if (m.from === "visitor" && tapLabel && tapLabel.value === m.text) { txt = tapLabel.label; tapLabel = null; }
    var d = bubble(m.from, txt);
    if (m.media) {
      if (m.media.type === "image") {
        var img = document.createElement("img");
        img.src = m.media.url; img.alt = "Photo";
        d.appendChild(img);
      } else {
        var a = document.createElement("a");
        a.href = m.media.url; a.target = "_blank"; a.rel = "noopener noreferrer";
        a.textContent = "Open file";
        d.appendChild(document.createElement("br")); d.appendChild(a);
      }
    }
    return true;
  }
  function merge(list) {
    var fresh = 0, added = false;
    for (var i = 0; i < list.length; i++) {
      if (addMessage(list[i])) { added = true; if (list[i].from !== "visitor") fresh++; }
    }
    if (added) showChips();
    if (list.length) scroll();
    return fresh;
  }
  function setStatus(s) {
    status = s || "";
    var n = $("hint");
    if (status === "human" && !n) {
      n = document.createElement("div"); n.id = "hint"; n.className = "note";
      n.textContent = "A team member will reply here as soon as they can.";
      $("list").appendChild(n); scroll();
    } else if (status !== "human" && n) n.remove();
  }
  function clearChips() { var c = $("chips"); if (c) c.remove(); }
  // E6b: tap buttons under the newest message when it is a numbered question from the assistant.
  // A tap sends the number (or CANCEL) exactly as if it had been typed, and shows the label.
  function showChips() {
    clearChips();
    var m = newest;
    if (!m || m.from !== "bot" || !m.choices || !m.choices.length || status === "human") return;
    if (Date.now() - Date.parse(m.at) > 86400000) return;
    var box = document.createElement("div");
    box.id = "chips";
    m.choices.forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = c.label;
      b.addEventListener("click", function () {
        var all = box.querySelectorAll("button");
        for (var i = 0; i < all.length; i++) all[i].disabled = true;
        clearChips();
        send(c.value, c.label);
      });
      box.appendChild(b);
    });
    $("list").appendChild(box);
  }
  function note(t) {
    var n = document.createElement("div"); n.className = "note"; n.textContent = t;
    $("list").appendChild(n); scroll();
  }
  function afterNew(fresh) {
    if (!fresh) return;
    lastActive = Date.now();
    if (!isOpen || document.hidden) { unread += fresh; post("unread", { n: unread }); }
  }
  function schedule() {
    clearTimeout(pollT);
    var idle = Date.now() - lastActive, ms;
    if (isOpen && !document.hidden) { ms = idle < 120000 ? 4000 : idle < 600000 ? 10000 : 0; }
    else { ms = idle < 1800000 && started ? 30000 : 0; }
    if (!ms) return;
    pollT = setTimeout(poll, ms);
  }
  function poll() {
    var body = { visitor: visitor };
    if (last) body.since = last;
    api("POST", "/poll", body).then(function (d) {
      afterNew(merge(d.messages || []));
      setStatus(d.status);
    }).catch(function () {}).then(schedule);
  }
  function wake() { lastActive = Date.now(); clearTimeout(pollT); if (started) poll(); }

  // E9b: the owner's start chips, shown under the greeting of a new chat. A tap sends the chip text
  // as a normal message. They go away on a tap and on any message (addMessage and send clear them).
  function showStartChips() {
    clearChips();
    var list = cfg && Array.isArray(cfg.chips) ? cfg.chips : [];
    if (!list.length) return;
    var box = document.createElement("div");
    box.id = "chips";
    list.forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = c.label;
      b.addEventListener("click", function () {
        var all = box.querySelectorAll("button");
        for (var i = 0; i < all.length; i++) all[i].disabled = true;
        send(c.text);
      });
      box.appendChild(b);
    });
    $("list").appendChild(box);
    scroll();
  }
  function showChat() {
    show("s-chat");
    if (!Object.keys(seen).length && !$("greet")) {
      var g = bubble("greet", cfg.greeting); g.id = "greet";
      showStartChips();
    }
  }
  function start() {
    if (started) return;
    api("GET", "/config").then(function (c) {
      cfg = c;
      document.documentElement.style.setProperty("--c", c.color);
      $("title").textContent = c.title;
      document.title = c.title;
      post("config", { enabled: true, color: c.color, title: c.title });
      return api("POST", "/poll", { visitor: visitor });
    }).then(function (d) {
      started = true;
      var msgs = d.messages || [];
      merge(msgs);
      if (!cfg.open && !msgs.length) {
        $("off-msg").textContent = cfg.offline_message;
        show("s-offline");
      } else if (cfg.ask_contact && !msgs.length) {
        $("ask-hi").textContent = cfg.greeting;
        show("s-ask");
      } else { showChat(); }
      setStatus(d.status);
      schedule();
    }).catch(function (e) {
      if (e && e.status === 404) post("config", { enabled: false });
      else { show("s-load"); document.querySelector("#s-load .note").textContent = "Chat is not available right now."; }
    });
  }

  function send(text, shown) {
    var label = shown || text;
    newest = null;
    tapLabel = shown ? { value: text, label: shown } : null;
    clearChips();
    var mid = rid(), el = bubble("visitor pending", label);
    scroll();
    var greet = $("greet"); if (greet && Object.keys(seen).length === 0) { /* keep greeting visible */ }
    var body = { visitor: visitor, mid: mid, text: text };
    if (contact.name) body.name = contact.name;
    if (contact.contact) body.contact = contact.contact;
    if (source) body.source = source;
    function go() {
      el.className = "m visitor pending";
      return api("POST", "/messages", body).then(function (d) {
        el.remove();
        contact = { name: "", contact: "" };
        afterNew(merge(d.messages || []));
        setStatus(d.status);
        lastActive = Date.now(); schedule();
      }).catch(function (e) {
        el.className = "m visitor failed";
        el.textContent = label + " (not sent, tap to retry)";
        el.onclick = function () { el.onclick = null; el.textContent = label; go(); };
      });
    }
    go();
  }

  $("send").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var t = $("msg").value.trim();
    if (!t) return;
    $("msg").value = ""; $("msg").style.height = "auto";
    send(t);
  });
  $("msg").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("send").dispatchEvent(new Event("submit", { cancelable: true })); }
  });
  $("msg").addEventListener("input", function () { this.style.height = "auto"; this.style.height = Math.min(this.scrollHeight, 96) + "px"; });
  $("x").addEventListener("click", function () { post("close"); });
  $("a-go").addEventListener("click", function () {
    contact = { name: $("a-name").value.trim(), contact: $("a-contact").value.trim() };
    showChat(); $("msg").focus();
  });
  $("a-skip").addEventListener("click", function () { showChat(); $("msg").focus(); });
  $("o-go").addEventListener("click", function () {
    var text = $("o-text").value.trim(), c = $("o-contact").value.trim(), err = $("o-err");
    err.textContent = "";
    if (!c) { err.textContent = "Add a phone number or email so we can reach you."; return; }
    if (!text) { err.textContent = "Write your message first."; return; }
    var btn = $("o-go"); btn.disabled = true;
    api("POST", "/offline", { visitor: visitor, mid: rid(), name: $("o-name").value.trim(), contact: c, text: text, source: source }).then(function (d) {
      showChat();
      merge(d.messages || []);
      setStatus(d.status);
      note("Thanks, we got your message. We will reply to you here and on the contact you gave.");
      wake();
    }).catch(function (e) {
      err.textContent = e.status === 422 || e.status === 429 ? e.message : "Could not send. Please try again.";
    }).then(function () { btn.disabled = false; });
  });

  document.addEventListener("visibilitychange", function () { if (!document.hidden && started) { if (isOpen) { unread = 0; post("unread", { n: 0 }); } wake(); } });

  if (embedded) {
    window.addEventListener("message", function (e) {
      if (e.source !== window.parent) return;
      var d = e.data;
      if (!d || d.bizmate !== true) return;
      if (d.type === "init" && typeof d.visitor === "string" && !visitor) { visitor = d.visitor; source = d.source && typeof d.source === "object" ? d.source : null; start(); }
      else if (d.type === "open") { isOpen = true; unread = 0; post("unread", { n: 0 }); wake(); setTimeout(function () { var m = $("msg"); if (m && $("s-chat").className === "on") m.focus(); }, 50); }
      else if (d.type === "closed") { isOpen = false; schedule(); }
    });
    post("ready");
  } else {
    // Opened on its own (the preview link in settings): keep a visitor id for this tab only.
    try { visitor = sessionStorage.getItem("bm_pv") || ""; } catch (e) {}
    if (!visitor) {
      var a = new Uint8Array(24), s = "";
      crypto.getRandomValues(a);
      var abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
      for (var i = 0; i < a.length; i++) s += abc.charAt(a[i] % 64);
      visitor = s;
      try { sessionStorage.setItem("bm_pv", s); } catch (e) {}
    }
    $("x").style.display = "none";
    start();
  }
})();
`;

// The chat page for one widget key (already checked against KEY_RE by the caller).
export function chatPageHtml(key) {
  const script = SCRIPT.replace("__KEY__", JSON.stringify(key));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Chat</title><style>${CSS}</style></head><body>${BODY}<script>${script}</script></body></html>`;
}

// frame-ancestors: the business's own sites, plus BizMate's frontends (the settings preview).
export function chatPageHeaders(allowedOrigins, env) {
  const own = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ancestors = ["'self'", ...own, ...(allowedOrigins || [])].join(" ");
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${ancestors}`,
  };
}
