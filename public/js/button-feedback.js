// Button feedback for the whole app. Loaded early on every page.
// When a button is clicked and that click starts network requests, the button
// shows "Saving..." with a spinner, then "Saved ✓" (or "Failed ✕") for a moment.
// It never changes the button's own text or handlers: it only draws an overlay,
// so page code keeps working unchanged. Clicks on a busy button (and during the short result flash) are ignored.
(function () {
  if (window.__fbInstalled) return;
  window.__fbInstalled = true;
  var cfg = Object.assign({ attachMs: 4000, quietMs: 350, okMs: 1500, errMs: 3000 }, window.__fbConfig || {});

  var VERBS = {
    save: ["Saving…", "Saved ✓"], enroll: ["Enrolling…", "Enrolled ✓"], send: ["Sending…", "Sent ✓"],
    schedule: ["Scheduling…", "Scheduled ✓"], delete: ["Deleting…", "Deleted ✓"], stop: ["Stopping…", "Stopped ✓"],
    cancel: ["Cancelling…", "Cancelled ✓"], import: ["Importing…", "Imported ✓"], upload: ["Uploading…", "Uploaded ✓"],
    create: ["Creating…", "Created ✓"], update: ["Updating…", "Updated ✓"], connect: ["Connecting…", "Connected ✓"],
    disconnect: ["Disconnecting…", "Disconnected ✓"], refresh: ["Refreshing…", "Refreshed ✓"], add: ["Adding…", "Added ✓"],
    remove: ["Removing…", "Removed ✓"], sign: ["Signing in…", "Signed in ✓"], log: ["Logging in…", "Logged in ✓"],
    login: ["Logging in…", "Logged in ✓"], submit: ["Submitting…", "Submitted ✓"], load: ["Loading…", "Loaded ✓"],
    search: ["Searching…", "Done ✓"], test: ["Testing…", "Done ✓"], verify: ["Verifying…", "Verified ✓"],
    approve: ["Approving…", "Approved ✓"], opt: ["Updating…", "Updated ✓"], export: ["Exporting…", "Exported ✓"],
    copy: ["Copying…", "Copied ✓"], reset: ["Resetting…", "Reset ✓"], restore: ["Restoring…", "Restored ✓"]
  };
  function textsFor(btn) {
    var first = String(btn.textContent || "").trim().split(/\s+/)[0] || "";
    first = first.toLowerCase().replace(/[^a-z]/g, "");
    return VERBS[first] || ["Working…", "Done ✓"];
  }

  var style = document.createElement("style");
  style.textContent =
    "button.fb-busy,button.fb-ok,button.fb-err{position:relative;color:transparent!important;pointer-events:none}" +
    "button.fb-busy::after,button.fb-ok::after,button.fb-err::after{content:attr(data-fb-text);position:absolute;left:0;right:0;top:0;bottom:0;" +
    "display:flex;align-items:center;justify-content:center;white-space:nowrap;color:var(--fb-fg,#fff);font:inherit}" +
    "button.fb-ok{background:#2e7d32!important;border-color:#2e7d32!important}" +
    "button.fb-err{background:#c62828!important;border-color:#c62828!important}" +
    "button.fb-ok::after,button.fb-err::after{color:#fff}" +
    "button.fb-busy::before{content:'';position:absolute;left:14px;top:50%;width:14px;height:14px;margin-top:-9px;" +
    "border:2px solid var(--fb-fg,#fff);border-right-color:transparent;border-radius:50%;animation:fb-spin .7s linear infinite}" +
    "@keyframes fb-spin{to{transform:rotate(360deg)}}" +
    "@media (prefers-reduced-motion:reduce){button.fb-busy::before{animation:none}}";
  (document.head || document.documentElement).appendChild(style);

  var cur = null;

  function clearState(btn) {
    btn.classList.remove("fb-busy", "fb-ok", "fb-err");
    btn.removeAttribute("data-fb-text");
    btn.removeAttribute("aria-busy");
    btn.style.removeProperty("--fb-fg");
    if (btn.__fbTimer) {
      clearTimeout(btn.__fbTimer);
      btn.__fbTimer = null;
    }
  }

  function setState(btn, cls, text) {
    if (!btn.classList.contains("fb-busy") && !btn.classList.contains("fb-ok") && !btn.classList.contains("fb-err")) {
      try {
        btn.style.setProperty("--fb-fg", getComputedStyle(btn).color);
      } catch (e) {}
    }
    btn.classList.remove("fb-busy", "fb-ok", "fb-err");
    btn.classList.add(cls);
    btn.setAttribute("data-fb-text", text);
    if (cls === "fb-busy") btn.setAttribute("aria-busy", "true");
    else btn.removeAttribute("aria-busy");
  }

  function finish(rec) {
    if (rec.done) return;
    rec.done = true;
    clearTimeout(rec.attachTimer);
    clearTimeout(rec.quietTimer);
    if (cur === rec) cur = null;
    if (!rec.attached) return;
    var btn = rec.btn;
    setState(btn, rec.failed ? "fb-err" : "fb-ok", rec.failed ? "Failed ✕" : rec.texts[1]);
    btn.__fbTimer = setTimeout(function () {
      clearState(btn);
    }, rec.failed ? cfg.errMs : cfg.okMs);
  }

  function begin(btn) {
    if (cur) finish(cur);
    if (btn.__fbTimer) clearState(btn);
    var rec = { btn: btn, texts: textsFor(btn), inflight: 0, failed: false, attached: false, done: false };
    rec.attachTimer = setTimeout(function () {
      if (!rec.attached) {
        rec.done = true;
        if (cur === rec) cur = null;
      }
    }, cfg.attachMs);
    cur = rec;
  }

  function track(rec, p) {
    clearTimeout(rec.quietTimer);
    if (!rec.attached) {
      rec.attached = true;
      setState(rec.btn, "fb-busy", rec.texts[0]);
    }
    rec.inflight++;
    p.then(
      function (res) {
        if (res && res.ok === false) rec.failed = true;
      },
      function () {
        rec.failed = true;
      }
    ).then(function () {
      rec.inflight--;
      if (rec.inflight <= 0 && !rec.done) {
        rec.quietTimer = setTimeout(function () {
          finish(rec);
        }, cfg.quietMs);
      }
    });
  }

  var origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function () {
      var p = origFetch.apply(this, arguments);
      var rec = cur;
      if (rec && !rec.done && p && typeof p.then === "function") track(rec, p);
      return p;
    };
  }

  document.addEventListener(
    "click",
    function (e) {
      var t = e.target;
      var btn = t && t.closest ? t.closest("button") : null;
      if (!btn) return;
      if (btn.classList.contains("fb-busy") || btn.classList.contains("fb-ok") || btn.classList.contains("fb-err")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      begin(btn);
    },
    true
  );
})();
