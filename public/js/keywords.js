import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadRules();
});

const form = document.getElementById("rule-form");
const submitBtn = document.getElementById("submit-btn");
const formTitle = document.getElementById("form-title");
const cancelBtn = document.getElementById("cancel-edit");
const errorText = document.getElementById("error-text");
const listEl = document.getElementById("rule-list");
const emptyState = document.getElementById("empty-state");
const editIdField = document.getElementById("edit-id");

async function loadRules() {
  try {
    renderList(await apiFetch("/api/keyword-rules"));
  } catch (err) {
    showError(err.message);
  }
}

function renderList(rules) {
  listEl.innerHTML = "";
  emptyState.style.display = rules.length === 0 ? "block" : "none";
  for (const rule of rules) {
    const card = document.createElement("div");
    card.className = "item-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${escapeHtml((rule.keywords || []).join(", "))}
          <span class="badge ${rule.enabled ? "" : "off"}">${rule.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <div class="item-meta">${rule.match_type === "exact" ? "Exact match" : "Contains"}${rule.handoff ? " · hands off to a person" : ""} · used ${rule.hits || 0} times</div>
        <div class="item-desc">${escapeHtml(rule.reply)}</div>
        <div class="item-actions">
          <button class="small-btn secondary-btn" data-action="edit">Edit</button>
          <button class="small-btn secondary-btn" data-action="toggle">${rule.enabled ? "Disable" : "Enable"}</button>
          <button class="small-btn danger-btn" data-action="delete">Delete</button>
        </div>
      </div>`;
    card.querySelector('[data-action="edit"]').addEventListener("click", () => startEdit(rule));
    card.querySelector('[data-action="toggle"]').addEventListener("click", () => patch(rule.id, { enabled: !rule.enabled }));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => removeRule(rule));
    listEl.appendChild(card);
  }
}

function startEdit(rule) {
  editIdField.value = rule.id;
  document.getElementById("keywords").value = (rule.keywords || []).join(", ");
  document.getElementById("match-type").value = rule.match_type;
  document.getElementById("reply").value = rule.reply;
  document.getElementById("handoff").checked = !!rule.handoff;
  formTitle.textContent = "Editing auto-reply";
  submitBtn.textContent = "Save changes";
  cancelBtn.style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetForm() {
  form.reset();
  editIdField.value = "";
  formTitle.textContent = "Add auto-reply";
  submitBtn.textContent = "Add";
  cancelBtn.style.display = "none";
}
cancelBtn.addEventListener("click", resetForm);

async function patch(id, body) {
  try {
    await apiFetch(`/api/keyword-rules/${id}`, { method: "PATCH", body });
    loadRules();
  } catch (err) {
    showError(err.message);
  }
}

async function removeRule(rule) {
  if (!confirm("Delete this auto-reply?")) return;
  try {
    await apiFetch(`/api/keyword-rules/${rule.id}`, { method: "DELETE" });
    loadRules();
  } catch (err) {
    showError(err.message);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();
  submitBtn.disabled = true;
  try {
    const payload = {
      keywords: document.getElementById("keywords").value,
      match_type: document.getElementById("match-type").value,
      reply: document.getElementById("reply").value,
      handoff: document.getElementById("handoff").checked,
    };
    const editId = editIdField.value;
    if (editId) await apiFetch(`/api/keyword-rules/${editId}`, { method: "PATCH", body: payload });
    else await apiFetch("/api/keyword-rules", { method: "POST", body: payload });
    resetForm();
    loadRules();
  } catch (err) {
    showError(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

function showError(msg) {
  errorText.textContent = msg;
  errorText.classList.add("visible");
}
function hideError() {
  errorText.classList.remove("visible");
}
function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
