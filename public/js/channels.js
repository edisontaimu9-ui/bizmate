import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else load();
});

const $ = (id) => document.getElementById(id);

function show(id, on) {
  $(id).style.display = on ? "" : "none";
}

function render(s) {
  const owner = s.role === "owner";
  $("wa-state").textContent = s.whatsapp.connected ? "Connected." : "Not connected yet.";
  show("wa-link", owner);
  $("web-state").textContent = s.web.enabled ? "On. The chat button shows on your website." : "Off.";

  const tg = s.telegram;
  $("tg-state").textContent = tg.connected ? `Connected as @${tg.username}.` : "Not connected.";
  show("tg-connected", tg.connected);
  show("tg-form", !tg.connected && owner);
  show("tg-owner-note", !owner);
  show("tg-disconnect", tg.connected && owner);
  show("tg-refresh", tg.connected && owner);
  if (tg.connected) $("tg-open").href = `https://t.me/${encodeURIComponent(tg.username)}`;
  renderAssistant(s.assistant || {});
}

const AS_CHANNELS = [
  ["whatsapp", "WhatsApp"],
  ["web", "Website chat"],
  ["telegram", "Telegram"],
];

// E6: one row per channel with the state and a button. Built with textContent only.
function renderAssistant(map) {
  const box = $("as-rows");
  box.textContent = "";
  for (const [id, label] of AS_CHANNELS) {
    const on = map[id] !== false;
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid #e3ebe9";
    const text = document.createElement("div");
    const name = document.createElement("b");
    name.textContent = label;
    const state = document.createElement("div");
    state.className = "set-hint";
    state.style.margin = "2px 0 0";
    state.textContent = on ? "Automatic replies are on." : "Off. New messages go straight to your team.";
    text.append(name, state);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = on ? "small-btn danger-btn" : "small-btn";
    btn.textContent = on ? "Turn off" : "Turn on";
    btn.addEventListener("click", () => setAssistant(id, label, !on, btn));
    row.append(text, btn);
    box.append(row);
  }
}

async function setAssistant(channel, label, enabled, btn) {
  $("as-error").textContent = "";
  if (!enabled && !confirm(`Turn off automatic replies on ${label}? New messages there go to your team and customers get no automatic reply.`)) return;
  btn.disabled = true;
  try {
    const r = await apiFetch("/api/channels/assistant", { method: "PATCH", body: { channel, enabled } });
    renderAssistant(r.assistant);
  } catch (err) {
    $("as-error").textContent = err.message;
    btn.disabled = false;
  }
}

async function load() {
  try {
    render(await apiFetch("/api/channels"));
  } catch (err) {
    $("tg-error").textContent = err.message;
  }
}

$("tg-connect").addEventListener("click", async () => {
  const btn = $("tg-connect");
  const token = $("tg-token").value.trim();
  $("tg-error").textContent = "";
  if (!token) {
    $("tg-error").textContent = "Paste the token from BotFather first.";
    return;
  }
  btn.disabled = true;
  try {
    await apiFetch("/api/channels/telegram", { method: "POST", body: { token } });
    $("tg-token").value = "";
    await load();
  } catch (err) {
    $("tg-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$("tg-refresh").addEventListener("click", async () => {
  const btn = $("tg-refresh");
  $("tg-error").textContent = "";
  btn.disabled = true;
  try {
    await apiFetch("/api/channels/telegram/refresh", { method: "POST" });
    btn.textContent = "Connection updated";
    setTimeout(() => { btn.textContent = "Update connection"; }, 3000);
  } catch (err) {
    $("tg-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$("tg-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Telegram? Your bot stops answering and you cannot reply to Telegram chats until you connect again.")) return;
  try {
    await apiFetch("/api/channels/telegram", { method: "DELETE" });
    await load();
  } catch (err) {
    $("tg-error").textContent = err.message;
  }
});
