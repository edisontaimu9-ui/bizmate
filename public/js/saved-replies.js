import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadReplies();
});

const form = document.getElementById("reply-form-sr");
const submitBtn = document.getElementById("submit-btn");
const formTitle = document.getElementById("form-title");
const cancelBtn = document.getElementById("cancel-edit");
const errorText = document.getElementById("error-text");
const listEl = document.getElementById("reply-list");
const emptyState = document.getElementById("empty-state");
const editIdField = document.getElementById("edit-id");
const titleField = document.getElementById("title");
const bodyField = document.getElementById("body");
const channelField = document.getElementById("channel");
const CHANNEL_LABELS = { whatsapp: "WhatsApp only", web: "Website chat only", telegram: "Telegram only" };

async function loadReplies() {
  try {
    renderList(await apiFetch("/api/saved-replies"));
  } catch (err) {
    showError(err.message);
  }
}

function renderList(replies) {
  listEl.innerHTML = "";
  emptyState.style.display = replies.length === 0 ? "block" : "none";
  for (const r of replies) {
    const card = document.createElement("div");
    card.className = "item-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${escapeHtml(r.title)}</div>
        <div class="item-desc">${escapeHtml(r.body)}</div>
        <div class="item-desc" style="font-size:12px;opacity:.75">Used in: ${escapeHtml(CHANNEL_LABELS[r.channel] || "All channels")}</div>
        <div class="item-actions">
          <button class="small-btn secondary-btn" data-action="edit">Edit</button>
          <button class="small-btn danger-btn" data-action="delete">Delete</button>
        </div>
      </div>`;
    card.querySelector('[data-action="edit"]').addEventListener("click", () => startEdit(r));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => removeReply(r));
    listEl.appendChild(card);
  }
}

function startEdit(r) {
  hideError();
  editIdField.value = r.id;
  titleField.value = r.title;
  bodyField.value = r.body;
  channelField.value = r.channel || "";
  formTitle.textContent = "Editing saved reply";
  submitBtn.textContent = "Save changes";
  cancelBtn.style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetForm() {
  form.reset();
  editIdField.value = "";
  formTitle.textContent = "Add saved reply";
  submitBtn.textContent = "Add";
  cancelBtn.style.display = "none";
}
cancelBtn.addEventListener("click", resetForm);

async function removeReply(r) {
  if (!confirm("Delete this saved reply?")) return;
  hideError();
  try {
    await apiFetch(`/api/saved-replies/${r.id}`, { method: "DELETE" });
    if (editIdField.value === r.id) resetForm();
    loadReplies();
  } catch (err) {
    showError(err.message);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();
  submitBtn.disabled = true;
  try {
    const payload = { title: titleField.value, body: bodyField.value, channel: channelField.value || null };
    const editId = editIdField.value;
    if (editId) await apiFetch(`/api/saved-replies/${editId}`, { method: "PATCH", body: payload });
    else await apiFetch("/api/saved-replies", { method: "POST", body: payload });
    resetForm();
    loadReplies();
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
