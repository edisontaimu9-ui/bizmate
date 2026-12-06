import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else {
    loadSettings();
    loadAppointments();
  }
});

const form = document.getElementById("settings-form");
const errorText = document.getElementById("error-text");
const savedText = document.getElementById("saved-text");
const listEl = document.getElementById("appt-list");
const emptyState = document.getElementById("empty-state");
const dayBoxes = [...document.querySelectorAll("#days input")];
const $ = (id) => document.getElementById(id);

async function loadSettings() {
  try {
    const s = await apiFetch("/api/booking-settings");
    $("enabled").checked = !!s.enabled;
    $("keywords").value = (s.trigger_keywords || []).join(", ");
    dayBoxes.forEach((b) => { b.checked = (s.work_days || []).includes(Number(b.value)); });
    $("open").value = s.open_time;
    $("close").value = s.close_time;
    $("slot").value = s.slot_minutes;
    $("ahead").value = s.days_ahead;
    $("capacity").value = s.capacity;
    $("tz").value = s.tz;
  } catch (err) {
    showError(err.message);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();
  savedText.style.display = "none";
  $("save-btn").disabled = true;
  try {
    await apiFetch("/api/booking-settings", {
      method: "PATCH",
      body: {
        enabled: $("enabled").checked,
        trigger_keywords: $("keywords").value,
        work_days: dayBoxes.filter((b) => b.checked).map((b) => Number(b.value)),
        open_time: $("open").value,
        close_time: $("close").value,
        slot_minutes: Number($("slot").value),
        days_ahead: Number($("ahead").value),
        capacity: Number($("capacity").value),
        tz: $("tz").value.trim(),
      },
    });
    savedText.style.display = "block";
    loadAppointments();
  } catch (err) {
    showError(err.message);
  } finally {
    $("save-btn").disabled = false;
  }
});

async function loadAppointments() {
  try {
    renderList(await apiFetch("/api/appointments"));
  } catch (err) {
    showError(err.message);
  }
}

function renderList(rows) {
  listEl.innerHTML = "";
  emptyState.style.display = rows.length === 0 ? "block" : "none";
  for (const a of rows) {
    const card = document.createElement("div");
    card.className = "item-card";
    const open = a.status === "pending" || a.status === "confirmed";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${esc(a.when)}
          <span class="badge ${a.status === "confirmed" ? "" : "off"}">${esc(a.status)}</span>
        </div>
        <div class="item-meta">${esc(a.customer_name || (a.whatsapp_number ? "+" + a.whatsapp_number : "Website visitor"))}${a.service ? " · " + esc(a.service) : ""}</div>
        <div class="item-actions">
          ${a.status === "pending" ? '<button class="small-btn secondary-btn" data-s="confirmed">Confirm</button><button class="small-btn danger-btn" data-s="declined">Decline</button>' : ""}
          ${a.status === "confirmed" ? '<button class="small-btn danger-btn" data-s="cancelled">Cancel</button>' : ""}
          ${a.conversation_id ? `<a class="small-btn secondary-btn" href="conversation.html?id=${encodeURIComponent(a.conversation_id)}">Open chat</a>` : ""}
        </div>
      </div>`;
    if (open) {
      card.querySelectorAll("[data-s]").forEach((btn) => btn.addEventListener("click", () => setStatus(a, btn.dataset.s)));
    }
    listEl.appendChild(card);
  }
}

async function setStatus(a, status) {
  hideError();
  try {
    const r = await apiFetch(`/api/appointments/${a.id}`, { method: "PATCH", body: { status } });
    if (!r.notified) showError("Saved, but the customer could not be messaged (free-form messages only work within 24 hours of their last message). Message them from the chat.");
    loadAppointments();
  } catch (err) {
    showError(err.message);
  }
}

function showError(msg) {
  errorText.textContent = msg;
  errorText.classList.add("visible");
}
function hideError() {
  errorText.classList.remove("visible");
}
function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
