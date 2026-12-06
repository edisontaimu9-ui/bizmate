// D6 to D8: "Connect with Facebook" on the WhatsApp page (owner only). Opens Meta's
// Embedded Signup, sends the result to the Worker, and shows how a number connected this
// way is doing, including the WhatsApp Business app history import. The card stays hidden
// until the Worker says the feature is switched on (Meta approval + two settings).
// All text comes from the server and is inserted with textContent.
import { apiFetch } from "./api.js";

const card = document.getElementById("embedded-card");
if (card) init();

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function init() {
  const status = document.getElementById("embedded-status");
  const msg = document.getElementById("embedded-msg");
  const errorText = document.getElementById("embedded-error");
  const newBtn = document.getElementById("embedded-new");
  const appBtn = document.getElementById("embedded-app");
  let cfg = null;
  let pollTimer = null;
  let session = null; // from the Embedded Signup message event
  let code = null; // from the FB.login callback
  let finishTimer = null;
  let busy = false;

  function fail(m) {
    errorText.textContent = m;
    errorText.classList.add("visible");
  }
  function clearError() {
    errorText.textContent = "";
    errorText.classList.remove("visible");
  }
  function say(m) {
    msg.textContent = m || "";
  }

  function historyText(n) {
    if (!n.coexistence) return "";
    const s = n.history_status;
    if (s === "requested") return "Waiting for Meta to send your WhatsApp Business app chat history. Keep the app open on your phone.";
    if (s === "syncing") return `Importing your chat history… ${n.history_progress || 0}% (${n.history_messages} messages so far).`;
    if (s === "complete") return `Chat history imported: ${n.history_messages} messages in ${n.history_threads} chats. They are saved as closed chats.`;
    if (s === "declined") return "You chose not to share your chat history, so none was imported.";
    if (s === "failed") return "The chat history import did not start.";
    return "";
  }

  function render(data) {
    status.textContent = "";
    const rows = data.numbers || [];
    for (const n of rows) {
      const row = el("div", "wn-row");
      const top = el("div", "wn-top");
      top.appendChild(el("div", "wn-name", n.label || n.phone_number_id));
      top.appendChild(el("span", "status-badge assistant", n.status === "connected" ? "Connected" : "Disconnected"));
      row.appendChild(top);
      row.appendChild(
        el(
          "div",
          "item-meta",
          n.coexistence
            ? "Also in use on the WhatsApp Business app. What you type there shows in BizMate."
            : "Connected with Facebook."
        )
      );
      const h = historyText(n);
      if (h) row.appendChild(el("div", "item-meta", h));
      if (n.coexistence && n.history_status === "failed") {
        const retry = el("button", "secondary-btn", "Try the import again");
        retry.type = "button";
        retry.addEventListener("click", async () => {
          clearError();
          retry.disabled = true;
          try {
            await apiFetch("/api/whatsapp/embedded/sync", { method: "POST", body: { phoneNumberId: n.phone_number_id } });
            await load();
          } catch (err) {
            fail(err.message);
            retry.disabled = false;
          }
        });
        row.appendChild(retry);
      }
      status.appendChild(row);
    }
    if (!data.sqlReady && data.enabled) fail("The database is not ready for this yet. Run the D6 to D8 SQL, then reload.");
    const active = rows.some((n) => n.history_status === "requested" || n.history_status === "syncing");
    clearTimeout(pollTimer);
    if (active) pollTimer = setTimeout(load, 10000);
  }

  async function load() {
    try {
      const data = await apiFetch("/api/whatsapp/embedded");
      cfg = data;
      card.style.display = data.enabled || (data.numbers || []).length ? "" : "none";
      newBtn.style.display = data.enabled ? "" : "none";
      appBtn.style.display = data.enabled ? "" : "none";
      render(data);
    } catch {
      card.style.display = "none"; // not the owner, or the Worker is older: no card
    }
  }

  function loadSdk() {
    return new Promise((resolve, reject) => {
      if (window.FB) return resolve();
      window.fbAsyncInit = () => {
        window.FB.init({ appId: cfg.appId, autoLogAppEvents: true, xfbml: true, version: cfg.version });
        resolve();
      };
      const s = document.createElement("script");
      s.async = true;
      s.defer = true;
      s.crossOrigin = "anonymous";
      s.src = "https://connect.facebook.net/en_US/sdk.js";
      s.onerror = () => reject(new Error("Could not load Facebook. Check your connection and try again."));
      document.head.appendChild(s);
    });
  }

  // Meta sends the account ids (message event) and the one-time code (login callback) as two
  // separate events, in either order. The code lives 30 seconds, so send as soon as both are here.
  window.addEventListener("message", (event) => {
    if (!String(event.origin || "").endsWith("facebook.com")) return;
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!data || data.type !== "WA_EMBEDDED_SIGNUP") return;
    if (data.event === "CANCEL") {
      session = null;
      code = null;
      busy = false;
      say("");
      if (data.data && data.data.error_message) fail(String(data.data.error_message).slice(0, 300));
      return;
    }
    if (String(data.event || "").startsWith("FINISH")) {
      session = { event: data.event, wabaId: data.data && data.data.waba_id, phoneNumberId: data.data && data.data.phone_number_id };
      tryFinish();
    }
  });

  async function tryFinish() {
    if (!session || !code) return;
    const body = { code, event: session.event, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId || undefined };
    session = null;
    code = null;
    clearTimeout(finishTimer);
    say("Connecting your number…");
    try {
      const out = await apiFetch("/api/whatsapp/embedded/complete", { method: "POST", body });
      say(
        out.coexistence
          ? "Connected. Your WhatsApp Business app keeps working. Keep it open on your phone while your chat history is imported."
          : "Connected."
      );
      busy = false;
      await load();
      setTimeout(() => location.reload(), 4000);
    } catch (err) {
      busy = false;
      say("");
      fail(err.message);
    }
  }

  async function launch(appOnboarding) {
    if (busy || !cfg || !cfg.enabled) return;
    busy = true;
    clearError();
    say("Opening Facebook…");
    session = null;
    code = null;
    try {
      await loadSdk();
    } catch (err) {
      busy = false;
      say("");
      return fail(err.message);
    }
    const extras = { setup: {}, sessionInfoVersion: "3" };
    if (appOnboarding) extras.featureType = "whatsapp_business_app_onboarding";
    window.FB.login(
      (response) => {
        if (response && response.authResponse && response.authResponse.code) {
          code = response.authResponse.code;
          // If the account ids never arrive, stop waiting.
          finishTimer = setTimeout(() => {
            if (code && !session) {
              code = null;
              busy = false;
              say("");
              fail("Meta did not send your account details. Try again.");
            }
          }, 10000);
          tryFinish();
        } else {
          busy = false;
          say("");
        }
      },
      { config_id: cfg.configId, response_type: "code", override_default_response_type: true, extras }
    );
  }

  newBtn.addEventListener("click", () => launch(false));
  appBtn.addEventListener("click", () => launch(true));
  load();
}
