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
  renderChips(s.start_chips);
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

// E9b: quick start buttons. Rows are label + text; an existing button keeps its id so old Telegram
// keyboards keep working after an edit. Built with textContent and values only.
let chipLimits = { max: 4, label_max: 30, text_max: 200 };

function chipRow(chip) {
  const row = document.createElement("div");
  row.className = "ch-row";
  row.style.cssText = "padding:8px 0;border-top:1px solid #e3ebe9";
  if (chip.id) row.dataset.id = chip.id;
  const label = document.createElement("input");
  label.type = "text";
  label.className = "ch-label";
  label.maxLength = chipLimits.label_max;
  label.placeholder = "Button label, for example Prices";
  label.setAttribute("aria-label", "Button label");
  label.value = chip.label || "";
  const text = document.createElement("input");
  text.type = "text";
  text.className = "ch-text";
  text.maxLength = chipLimits.text_max;
  text.placeholder = "What it sends, for example What are your prices?";
  text.setAttribute("aria-label", "Text the button sends");
  text.style.marginTop = "6px";
  text.value = chip.text || "";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "small-btn danger-btn";
  remove.style.marginTop = "6px";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => {
    row.remove();
    syncChipAdd();
  });
  row.append(label, text, remove);
  return row;
}

function syncChipAdd() {
  $("ch-add").style.display = $("ch-rows").children.length >= chipLimits.max ? "none" : "";
}

function renderChips(sc) {
  if (!sc) return;
  chipLimits = { max: sc.max || 4, label_max: sc.label_max || 30, text_max: sc.text_max || 200 };
  const box = $("ch-rows");
  box.textContent = "";
  for (const chip of sc.chips || []) box.append(chipRow(chip));
  syncChipAdd();
}

$("ch-add").addEventListener("click", () => {
  if ($("ch-rows").children.length >= chipLimits.max) return;
  $("ch-rows").append(chipRow({}));
  syncChipAdd();
});

$("ch-save").addEventListener("click", async () => {
  const btn = $("ch-save");
  $("ch-error").textContent = "";
  const chips = [];
  for (const row of $("ch-rows").children) {
    const item = { label: row.querySelector(".ch-label").value.trim(), text: row.querySelector(".ch-text").value.trim() };
    if (row.dataset.id) item.id = row.dataset.id;
    if (!item.label && !item.text) continue; // an unfilled row is dropped
    chips.push(item);
  }
  btn.disabled = true;
  try {
    const r = await apiFetch("/api/channels/start-chips", { method: "PATCH", body: { chips } });
    renderChips({ ...chipLimits, chips: r.chips });
    btn.textContent = "Saved";
    setTimeout(() => { btn.textContent = "Save buttons"; }, 2500);
  } catch (err) {
    $("ch-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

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
