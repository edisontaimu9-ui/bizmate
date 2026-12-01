import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../index.html";
  else loadTemplates();
});

const listEl = document.getElementById("tpl-list");
const countEl = document.getElementById("tpl-count");
const errorEl = document.getElementById("tpl-error");
const searchEl = document.getElementById("search");
const statusEl = document.getElementById("status-filter");
const refreshBtn = document.getElementById("refresh-btn");

let templates = [];

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function loadTemplates() {
  errorEl.textContent = "";
  countEl.textContent = "Loading templates from Meta...";
  refreshBtn.disabled = true;
  try {
    const data = await apiFetch("/api/templates");
    templates = Array.isArray(data.templates) ? data.templates : [];
    render();
  } catch (err) {
    templates = [];
    listEl.innerHTML = "";
    countEl.textContent = "";
    errorEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    refreshBtn.disabled = false;
  }
}

function render() {
  const q = searchEl.value.trim().toLowerCase();
  const st = statusEl.value;
  const shown = templates.filter((t) => {
    if (st && t.status !== st) return false;
    if (!q) return true;
    return (t.name + " " + t.body + " " + (t.header || "")).toLowerCase().includes(q);
  });
  countEl.textContent = `${shown.length} of ${templates.length} templates`;
  listEl.innerHTML = "";
  if (templates.length === 0) {
    const note = document.createElement("div");
    note.className = "empty-state";
    note.textContent = "No templates found for this WhatsApp Business Account.";
    listEl.appendChild(note);
    return;
  }
  for (const t of shown) {
    const card = document.createElement("div");
    card.className = "form-card";
    const buttons = (t.buttons || [])
      .map((b) => `<span class="tpl-btn">${escapeHtml(b.type)}: ${escapeHtml(b.text)}${b.url ? " (" + escapeHtml(b.url) + ")" : ""}${b.phone ? " (" + escapeHtml(b.phone) + ")" : ""}</span>`)
      .join("");
    card.innerHTML = `
      <div class="tpl-head">
        <div class="tpl-name">${escapeHtml(t.name)}</div>
        <span class="chip st-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
      </div>
      <div class="tpl-meta">${escapeHtml(t.category)} | ${escapeHtml(t.language)}</div>
      ${t.header ? `<div class="tpl-body"><strong>${escapeHtml(t.header)}</strong></div>` : ""}
      <div class="tpl-body">${escapeHtml(t.body)}</div>
      ${t.footer ? `<div class="tpl-meta">${escapeHtml(t.footer)}</div>` : ""}
      ${buttons ? `<div class="tpl-buttons">${buttons}</div>` : ""}
      ${t.rejectedReason ? `<div class="tpl-reason">Rejected: ${escapeHtml(t.rejectedReason)}</div>` : ""}
    `;
    listEl.appendChild(card);
  }
}

searchEl.addEventListener("input", render);
statusEl.addEventListener("change", render);
refreshBtn.addEventListener("click", loadTemplates);
