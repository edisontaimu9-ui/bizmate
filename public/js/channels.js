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
  if (tg.connected) $("tg-open").href = `https://t.me/${encodeURIComponent(tg.username)}`;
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

$("tg-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Telegram? Your bot stops answering and you cannot reply to Telegram chats until you connect again.")) return;
  try {
    await apiFetch("/api/channels/telegram", { method: "DELETE" });
    await load();
  } catch (err) {
    $("tg-error").textContent = err.message;
  }
});
