import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else load();
});

const listEl = document.getElementById("lead-list");
const emptyState = document.getElementById("empty-state");
const errorText = document.getElementById("error-text");

async function load() {
  try {
    render(await apiFetch("/api/leads"));
  } catch (err) {
    errorText.textContent = err.message;
    errorText.classList.add("visible");
  }
}

function render(rows) {
  listEl.innerHTML = "";
  emptyState.style.display = rows.length === 0 ? "block" : "none";
  for (const r of rows) {
    const answers = Object.entries(r.collected || {}).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(" · ");
    const card = document.createElement("div");
    card.className = "item-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${esc(r.name || (r.whatsapp_number ? "+" + r.whatsapp_number : "Website visitor"))}
          <span class="badge ${r.lead_status === "hot" ? "" : "off"}">${esc(r.lead_status)} · ${esc(r.lead_score)}</span>
        </div>
        <div class="item-meta">${esc(r.lead_flow || "")}${r.name && r.whatsapp_number ? " · +" + esc(r.whatsapp_number) : ""}</div>
        <div class="item-desc">${answers}</div>
        <div class="item-actions">
          ${r.conversation_id ? `<a class="small-btn secondary-btn" href="conversation.html?id=${encodeURIComponent(r.conversation_id)}">Open chat</a>` : ""}
        </div>
      </div>`;
    listEl.appendChild(card);
  }
}

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
