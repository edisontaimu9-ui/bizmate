import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../index.html";
  else loadContacts();
});

const listEl = document.getElementById("contact-list");
const countEl = document.getElementById("contact-count");
const emptyEl = document.getElementById("empty-state");
const searchEl = document.getElementById("search");
const consentFilterEl = document.getElementById("consent-filter");
const tagFilterEl = document.getElementById("tag-filter");
const addForm = document.getElementById("add-form");
const addBtn = document.getElementById("add-btn");
const addError = document.getElementById("add-error");

const SHOW_LIMIT = 200;
const CONSENT_LABEL = { unknown: "Unknown", opted_in: "Opted in", opted_out: "Opted out" };

let contacts = [];
let openId = null;

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function loadContacts() {
  try {
    contacts = await apiFetch("/api/contacts");
    rebuildTagFilter();
    render();
  } catch (err) {
    countEl.textContent = err.message;
  }
}

function rebuildTagFilter() {
  const current = tagFilterEl.value;
  const tags = [...new Set(contacts.flatMap((c) => c.tags || []))].sort();
  tagFilterEl.innerHTML =
    `<option value="">All tags</option>` +
    tags.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  tagFilterEl.value = tags.includes(current) ? current : "";
}

function matches(c) {
  const q = searchEl.value.trim().toLowerCase().replace(/^\+/, "");
  if (q && !`${c.name || ""} ${c.whatsapp_number || ""}`.toLowerCase().includes(q)) return false;
  if (consentFilterEl.value && (c.opt_in_status || "unknown") !== consentFilterEl.value) return false;
  if (tagFilterEl.value && !(c.tags || []).includes(tagFilterEl.value)) return false;
  return true;
}

function render() {
  const rows = contacts.filter(matches);
  countEl.textContent = contacts.length ? `${rows.length} of ${contacts.length} contacts` : "";
  emptyEl.style.display = contacts.length === 0 ? "block" : "none";
  listEl.innerHTML = "";
  for (const c of rows.slice(0, SHOW_LIMIT)) listEl.appendChild(renderRow(c));
  if (rows.length > SHOW_LIMIT) {
    const note = document.createElement("div");
    note.className = "page-subtitle";
    note.textContent = `Showing the first ${SHOW_LIMIT}. Use search or filters to narrow down.`;
    listEl.appendChild(note);
  }
}

function renderRow(c) {
  const row = document.createElement("div");
  row.className = "conv-item contact-row";
  const status = c.opt_in_status || "unknown";
  row.innerHTML = `
    <div class="conv-top contact-head" role="button" tabindex="0">
      <span class="conv-name">${escapeHtml(c.name || c.whatsapp_number)}</span>
      <span class="status-badge consent-${escapeHtml(status)}">${escapeHtml(CONSENT_LABEL[status] || status)}</span>
    </div>
    <div class="conv-preview">${escapeHtml(c.name ? c.whatsapp_number : "")}</div>
    <div class="contact-tags">${(c.tags || []).map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`).join("")}</div>
  `;
  row.querySelector(".contact-head").addEventListener("click", () => {
    openId = openId === c.id ? null : c.id;
    render();
  });
  if (openId === c.id) row.appendChild(renderEditor(c));
  return row;
}

function parseCustom(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim();
    if (key && value) out[key] = value;
  }
  return out;
}

function renderEditor(c) {
  const panel = document.createElement("div");
  panel.className = "contact-edit";
  const status = c.opt_in_status || "unknown";
  const custom = Object.entries(c.custom_fields || {}).map(([k, v]) => `${k}: ${v}`).join("\n");
  const options = Object.entries(CONSENT_LABEL)
    .map(([value, label]) => `<option value="${value}"${value === status ? " selected" : ""}>${label}</option>`)
    .join("");
  panel.innerHTML = `
    <label>Name</label>
    <input data-f="name" type="text" value="${escapeHtml(c.name || "")}" />
    <label>Tags (comma separated)</label>
    <input data-f="tags" type="text" value="${escapeHtml((c.tags || []).join(", "))}" />
    <label>Custom fields (one per line, key: value)</label>
    <textarea data-f="custom" rows="3">${escapeHtml(custom)}</textarea>
    <label>Marketing consent</label>
    <select data-f="consent">${options}</select>
    <button type="button" data-act="save">Save</button>
    <div class="error-text" data-f="error"></div>
  `;
  panel.querySelector('[data-act="save"]').addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const errEl = panel.querySelector('[data-f="error"]');
    errEl.classList.remove("visible");
    const get = (f) => panel.querySelector(`[data-f="${f}"]`).value;
    const body = { name: get("name"), tags: get("tags"), customFields: parseCustom(get("custom")) };
    if (get("consent") !== status) body.optInStatus = get("consent");
    btn.disabled = true;
    try {
      const updated = await apiFetch(`/api/contacts/${c.id}`, { method: "PATCH", body });
      Object.assign(c, updated);
      rebuildTagFilter();
      render();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.add("visible");
      btn.disabled = false;
    }
  });
  return panel;
}

addForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  addError.classList.remove("visible");
  addBtn.disabled = true;
  try {
    await apiFetch("/api/contacts", {
      method: "POST",
      body: {
        whatsappNumber: document.getElementById("add-number").value,
        name: document.getElementById("add-name").value,
        tags: document.getElementById("add-tags").value,
        hasConsent: document.getElementById("add-consent").checked,
      },
    });
    addForm.reset();
    await loadContacts();
  } catch (err) {
    addError.textContent = err.message;
    addError.classList.add("visible");
  }
  addBtn.disabled = false;
});

searchEl.addEventListener("input", render);
consentFilterEl.addEventListener("change", render);
tagFilterEl.addEventListener("change", render);
