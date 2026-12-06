// E2: the script a business pastes on its website:
//   <script src="https://api.trybizmate.online/widget.js" data-key="wk_..." async></script>
// It adds a round button and an iframe that shows the chat page from the Worker. The visitor id
// is created and kept HERE (first-party storage on the business's own site), because storage in a
// third-party iframe is often blocked or wiped. It is handed to the iframe with postMessage, never
// put in a URL. No styles are injected as text: only style properties are set, so a strict
// Content-Security-Policy on the business's site does not break it.
export const LOADER_JS = `(function () {
  if (window.__bizmateChat) return;
  var script = document.currentScript || document.querySelector('script[src*="/widget.js"][data-key]');
  if (!script) return;
  var key = script.getAttribute("data-key") || "";
  if (!/^wk_[a-f0-9]{24}$/.test(key)) return;
  var origin;
  try { origin = new URL(script.src).origin; } catch (e) { return; }
  window.__bizmateChat = true;

  function visitorId() {
    var name = "bizmate_visitor_" + key, v = "";
    try { v = localStorage.getItem(name) || ""; } catch (e) {}
    if (/^[A-Za-z0-9_-]{24,64}$/.test(v)) return v;
    var a = new Uint8Array(24), s = "";
    (window.crypto || window.msCrypto).getRandomValues(a);
    var abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
    for (var i = 0; i < a.length; i++) s += abc.charAt(a[i] % 64);
    try { localStorage.setItem(name, s); } catch (e) {}
    return s;
  }
  var visitor = visitorId();

  // Where the visit began (kept on the business site, first visit wins) and the page the visitor is
  // on now. The Worker reads the UTM parameters from the landing address; it keeps no fragments.
  function sourceInfo() {
    var name = "bizmate_src_" + key, first = null;
    try { first = JSON.parse(localStorage.getItem(name) || "null"); } catch (e) {}
    var here = location.href.split("#")[0].slice(0, 500);
    if (!first || typeof first.landing !== "string") {
      first = { landing: here, referrer: String(document.referrer || "").slice(0, 500) };
      try { localStorage.setItem(name, JSON.stringify(first)); } catch (e) {}
    }
    return { page: here, landing: first.landing, referrer: first.referrer || "" };
  }

  function css(el, o) { for (var k in o) el.style[k] = o[k]; }
  var btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("aria-label", "Open chat");
  btn.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.6-.8L3 21l1.9-5.4A8.4 8.4 0 1 1 21 11.5z"/></svg>';
  css(btn, { position: "fixed", right: "16px", bottom: "16px", width: "56px", height: "56px", borderRadius: "50%", border: "0", background: "#0f7a6e", cursor: "pointer", zIndex: "2147483000", boxShadow: "0 4px 14px rgba(0,0,0,.25)", display: "none", padding: "0" });
  var badge = document.createElement("span");
  css(badge, { position: "absolute", top: "-2px", right: "-2px", minWidth: "18px", height: "18px", borderRadius: "9px", background: "#d93025", color: "#fff", font: "bold 11px/18px sans-serif", textAlign: "center", display: "none" });
  btn.appendChild(badge);

  var frame = document.createElement("iframe");
  frame.title = "Chat";
  frame.src = origin + "/widget/" + key;
  frame.setAttribute("allow", "");
  css(frame, { position: "fixed", border: "0", background: "#fff", display: "none", zIndex: "2147483001", boxShadow: "0 8px 30px rgba(0,0,0,.28)", borderRadius: "14px", colorScheme: "light" });

  var open = false;
  function layout() {
    var small = window.innerWidth <= 480;
    if (small) css(frame, { right: "0", left: "0", top: "0", bottom: "0", width: "100%", height: "100%", borderRadius: "0" });
    else css(frame, { right: "16px", left: "auto", top: "auto", bottom: "84px", width: Math.min(370, window.innerWidth - 32) + "px", height: Math.min(560, window.innerHeight - 110) + "px", borderRadius: "14px" });
    btn.style.display = small && open ? "none" : "block";
  }
  function say(type) { try { frame.contentWindow.postMessage({ bizmate: true, type: type }, origin); } catch (e) {} }
  function setOpen(v) {
    open = v;
    frame.style.display = v ? "block" : "none";
    btn.setAttribute("aria-label", v ? "Close chat" : "Open chat");
    if (v) { badge.style.display = "none"; }
    layout();
    say(v ? "open" : "closed");
  }
  btn.addEventListener("click", function () { setOpen(!open); });
  window.addEventListener("resize", layout);

  var shown = false;
  window.addEventListener("message", function (e) {
    if (e.origin !== origin || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || d.bizmate !== true) return;
    if (d.type === "ready") {
      try { frame.contentWindow.postMessage({ bizmate: true, type: "init", visitor: visitor, source: sourceInfo() }, origin); } catch (x) {}
    } else if (d.type === "config") {
      if (!d.enabled) { btn.remove(); frame.remove(); return; }
      if (/^#[0-9a-fA-F]{6}$/.test(d.color || "")) btn.style.background = d.color;
      if (!shown) { shown = true; btn.style.display = "block"; layout(); }
    } else if (d.type === "close") {
      setOpen(false);
    } else if (d.type === "unread") {
      var n = Number(d.n) || 0;
      badge.textContent = n > 9 ? "9+" : String(n);
      badge.style.display = n > 0 && !open ? "block" : "none";
    }
  });

  function mount() { document.body.appendChild(frame); document.body.appendChild(btn); }
  if (document.body) mount(); else document.addEventListener("DOMContentLoaded", mount);
})();
`;
