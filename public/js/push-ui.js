// Settings page: turn push notifications on or off for this phone.
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { firebaseConfig } from "./firebase-config.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

(function () {
  const btn = document.getElementById("push-btn");
  const testBtn = document.getElementById("push-test");
  const sub = document.getElementById("push-sub");
  const msg = document.getElementById("push-msg");
  if (!btn || !testBtn || !sub || !msg) return;

  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  function toBytes(b64u) {
    const b = b64u.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function current() {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, rej) => setTimeout(() => rej(new Error("App worker not ready, reload the page")), 6000)),
    ]);
    return { reg, s: await reg.pushManager.getSubscription() };
  }

  async function paint() {
    if (!supported) {
      sub.textContent = "This browser does not support push notifications.";
      btn.hidden = true;
      testBtn.hidden = true;
      return;
    }
    if (Notification.permission === "denied") {
      sub.textContent = "Blocked. Allow notifications for this site in the browser settings.";
      btn.hidden = true;
      testBtn.hidden = true;
      return;
    }
    btn.hidden = false;
    try {
      const { s } = await current();
      if (s) {
        sub.textContent = "On for this phone. You get an alert when a chat needs you.";
        btn.textContent = "Turn off";
        btn.classList.add("secondary-btn");
        testBtn.hidden = false;
      } else {
        sub.textContent = "Get an alert when a customer chat needs you.";
        btn.textContent = "Turn on";
        btn.classList.remove("secondary-btn");
        testBtn.hidden = true;
      }
    } catch (e) {
      msg.textContent = e.message || "Could not check notifications";
    }
  }

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    msg.textContent = "Working...";
    let created = null;
    try {
      const { reg, s } = await current();
      if (s) {
        await apiFetch("/api/push/unsubscribe", { method: "POST", body: { endpoint: s.endpoint } });
        await s.unsubscribe();
        msg.textContent = "Turned off.";
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          msg.textContent = "Permission was not given.";
        } else {
          const k = await apiFetch("/api/push/key");
          if (!k.key) throw new Error("Push is not set up on the server");
          created = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(k.key) });
          const j = created.toJSON();
          await apiFetch("/api/push/subscribe", { method: "POST", body: { endpoint: j.endpoint, keys: j.keys } });
          created = null;
          msg.textContent = "Turned on.";
        }
      }
    } catch (e) {
      if (created) { try { await created.unsubscribe(); } catch (e2) {} }
      msg.textContent = e.message || "Failed";
    } finally {
      btn.disabled = false;
      paint();
    }
  });

  testBtn.addEventListener("click", async () => {
    testBtn.disabled = true;
    msg.textContent = "Sending...";
    try {
      const r = await apiFetch("/api/push/test", { method: "POST", body: {} });
      msg.textContent = r.sent
        ? "Sent to " + r.sent + " device(s). It should arrive in a few seconds."
        : "Nothing was sent (" + (r.failed || 0) + " failed, " + (r.removed || 0) + " removed). Turn it off and on again.";
    } catch (e) {
      msg.textContent = e.message || "Failed";
    } finally {
      testBtn.disabled = false;
    }
  });

  paint();
})();
