import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { readFileText } from "./fileText.js";
import { uploadFile } from "./upload.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else { loadItems(); loadGaps(); }
});

const form = document.getElementById("knowledge-form");
const typeEl = document.getElementById("type");
const faqFields = document.getElementById("faq-fields");
const instructionFields = document.getElementById("instruction-fields");
const submitBtn = document.getElementById("submit-btn");
const formTitle = document.getElementById("form-title");
const cancelBtn = document.getElementById("cancel-edit");
const errorText = document.getElementById("error-text");
const listEl = document.getElementById("knowledge-list");
const emptyState = document.getElementById("empty-state");
const editIdField = document.getElementById("edit-id");

typeEl.addEventListener("change", updateFieldVisibility);
function updateFieldVisibility() {
  const isFaq = typeEl.value === "faq";
  faqFields.style.display = isFaq ? "block" : "none";
  instructionFields.style.display = isFaq ? "none" : "block";
}

// H6: questions the assistant could not answer.
const gapsCard = document.getElementById("gaps-card");
const gapsList = document.getElementById("gaps-list");
const gapsError = document.getElementById("gaps-error");

async function loadGaps() {
  try {
    renderGaps(await apiFetch("/api/knowledge/gaps"));
  } catch (err) {
    gapsCard.style.display = "none"; // the list is a bonus: never in the way of the page
    console.error(err);
  }
}

function renderGaps(gaps) {
  gapsList.innerHTML = "";
  gapsCard.style.display = gaps.length ? "block" : "none";
  for (const g of gaps) {
    const card = document.createElement("div");
    card.className = "item-card";
    const title = document.createElement("div");
    title.className = "item-title";
    title.textContent = g.question;
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = `Asked ${g.times} time${g.times === 1 ? "" : "s"}, last ${new Date(g.last_asked_at).toLocaleString()}`;
    const box = document.createElement("div");
    box.style.display = "none";
    const ta = document.createElement("textarea");
    ta.rows = 3;
    ta.maxLength = 4000;
    ta.placeholder = "Your answer to this question";
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "Save as FAQ";
    box.append(ta, save);
    const actions = document.createElement("div");
    actions.className = "item-actions";
    const answerBtn = document.createElement("button");
    answerBtn.type = "button";
    answerBtn.className = "small-btn secondary-btn";
    answerBtn.textContent = "Answer it";
    answerBtn.addEventListener("click", () => {
      box.style.display = box.style.display === "none" ? "block" : "none";
      if (box.style.display === "block") ta.focus();
    });
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "small-btn secondary-btn";
    dismissBtn.textContent = "Dismiss";
    dismissBtn.addEventListener("click", () => gapAction(g.id, "dismiss", {}, dismissBtn));
    actions.append(answerBtn, dismissBtn);
    if (g.conversation_id) {
      const open = document.createElement("a");
      open.className = "small-btn secondary-btn";
      open.href = `conversation.html?id=${encodeURIComponent(g.conversation_id)}`;
      open.textContent = "Open chat";
      actions.append(open);
    }
    save.addEventListener("click", () => gapAction(g.id, "faq", { answer: ta.value }, save));
    card.append(title, meta, actions, box);
    gapsList.append(card);
  }
}

// J12: every question the assistant could not answer, open or closed, as a CSV built by the server.
const gapsCsvBtn = document.getElementById("gaps-csv");
const gapsCsvNote = document.getElementById("gaps-csv-note");
gapsCsvBtn.addEventListener("click", async () => {
  gapsCsvBtn.disabled = true;
  gapsCsvNote.textContent = "Preparing...";
  try {
    const d = await apiFetch("/api/knowledge/gaps/export");
    const url = URL.createObjectURL(new Blob(["\uFEFF", d.csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = d.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    gapsCsvNote.textContent = `Saved ${d.count} question(s)${d.truncated ? " (the first 5000 only, open questions first)" : ""}, including ones already answered or dismissed. Times are Malawi time.`;
  } catch (err) {
    gapsCsvNote.textContent = err && err.message ? err.message : String(err);
  }
  gapsCsvBtn.disabled = false;
});

async function gapAction(id, what, body, btn) {
  gapsError.textContent = "";
  btn.disabled = true;
  try {
    await apiFetch(`/api/knowledge/gaps/${encodeURIComponent(id)}/${what}`, { method: "POST", body });
    await Promise.all([loadGaps(), what === "faq" ? loadItems() : Promise.resolve()]);
  } catch (err) {
    gapsError.textContent = err.message;
    btn.disabled = false;
  }
}

async function loadItems() {
  try {
    const items = await apiFetch("/api/knowledge");
    renderList(items);
  } catch (err) {
    showError(err.message);
  }
}

function renderList(items) {
  listEl.innerHTML = "";
  emptyState.style.display = items.length === 0 ? "block" : "none";

  for (const item of items) {
    const card = document.createElement("div");
    card.className = "item-card";
    const title = item.type === "faq" ? item.question : "Instruction";
    const body = item.type === "faq" ? item.answer : item.content;
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${escapeHtml(title)}
          <span class="badge ${item.enabled ? "" : "off"}">${item.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <div class="item-meta">${item.type === "faq" ? "FAQ" : "General instruction"}${item.file_url ? " · has attachment" : ""}${item.source_url ? " · from " + escapeHtml(item.source_url) : ""}</div>
        <div class="item-desc">${escapeHtml(body)}</div>
        <div class="item-actions">
          <button class="small-btn secondary-btn" data-action="edit">Edit</button>
          <button class="small-btn secondary-btn" data-action="toggle">${item.enabled ? "Disable" : "Enable"}</button>
          <button class="small-btn danger-btn" data-action="delete">Delete</button>
        </div>
      </div>
    `;
    card.querySelector('[data-action="edit"]').addEventListener("click", () => startEdit(item));
    card.querySelector('[data-action="toggle"]').addEventListener("click", () => toggleEnabled(item));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => removeItem(item));
    listEl.appendChild(card);
  }
}

function startEdit(item) {
  editIdField.value = item.id;
  typeEl.value = item.type;
  updateFieldVisibility();
  if (item.type === "faq") {
    document.getElementById("question").value = item.question || "";
    document.getElementById("answer").value = item.answer || "";
  } else {
    document.getElementById("content").value = item.content || "";
  }
  formTitle.textContent = "Editing knowledge item";
  submitBtn.textContent = "Save changes";
  cancelBtn.style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetForm() {
  form.reset();
  editIdField.value = "";
  updateFieldVisibility();
  formTitle.textContent = "Add knowledge";
  submitBtn.textContent = "Add";
  cancelBtn.style.display = "none";
}
cancelBtn.addEventListener("click", resetForm);

async function toggleEnabled(item) {
  try {
    await apiFetch(`/api/knowledge/${item.id}`, { method: "PATCH", body: { enabled: !item.enabled } });
    loadItems();
  } catch (err) {
    showError(err.message);
  }
}

async function removeItem(item) {
  if (!confirm("Delete this knowledge item? This can't be undone.")) return;
  try {
    await apiFetch(`/api/knowledge/${item.id}`, { method: "DELETE" });
    loadItems();
  } catch (err) {
    showError(err.message);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();
  submitBtn.disabled = true;

  try {
    const payload = { type: typeEl.value };
    if (typeEl.value === "faq") {
      payload.question = document.getElementById("question").value;
      payload.answer = document.getElementById("answer").value;
    } else {
      payload.content = document.getElementById("content").value;
    }

    const fileInput = document.getElementById("file");
    if (fileInput.files[0]) {
      payload.file_url = await uploadFile(fileInput.files[0], "knowledge");
    }

    const editId = editIdField.value;
    if (editId) {
      await apiFetch(`/api/knowledge/${editId}`, { method: "PATCH", body: payload });
    } else {
      await apiFetch("/api/knowledge", { method: "POST", body: payload });
    }

    resetForm();
    loadItems();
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

// Import from a website: fetch, review, then save as an instruction.
const importBtn = document.getElementById("import-btn");
const importPreview = document.getElementById("import-preview");
const importText = document.getElementById("import-text");
const importError = document.getElementById("import-error");
let importedUrl = "";

function importFail(msg) {
  importError.textContent = msg;
  importError.classList.add("visible");
}
importBtn.addEventListener("click", async () => {
  importError.classList.remove("visible");
  const url = document.getElementById("import-url").value.trim();
  if (!url) return importFail("Enter a web address first.");
  importBtn.disabled = true;
  importBtn.textContent = "Reading…";
  try {
    const r = await apiFetch("/api/knowledge/import-url", { method: "POST", body: { url } });
    importedUrl = r.url;
    importText.value = r.text;
    importPreview.style.display = "block";
    if (r.truncated) importFail("The page was long, so only the first part was used.");
  } catch (err) {
    importFail(err.message);
  } finally {
    importBtn.disabled = false;
    importBtn.textContent = "Read this page";
  }
});
document.getElementById("import-discard").addEventListener("click", () => {
  importPreview.style.display = "none";
  importText.value = "";
});
document.getElementById("import-save").addEventListener("click", async () => {
  importError.classList.remove("visible");
  const content = importText.value.trim();
  if (!content) return importFail("There is nothing to save.");
  try {
    await apiFetch("/api/knowledge", { method: "POST", body: importedUrl ? { type: "instruction", content, source_url: importedUrl } : { type: "instruction", content } });
    importPreview.style.display = "none";
    importText.value = "";
    document.getElementById("import-url").value = "";
    loadItems();
  } catch (err) {
    importFail(err.message);
  }
});

// Import from a PDF or text file: read it here, the server condenses the text.
const fileBtn = document.getElementById("import-file-btn");
fileBtn.addEventListener("click", async () => {
  importError.classList.remove("visible");
  const file = document.getElementById("import-file").files[0];
  fileBtn.disabled = true;
  fileBtn.textContent = "Reading…";
  try {
    const text = await readFileText(file);
    const r = await apiFetch("/api/knowledge/import-text", { method: "POST", body: { text, name: file.name } });
    importedUrl = "";
    importText.value = r.text;
    importPreview.style.display = "block";
    if (r.truncated) importFail("The file was long, so only the first part was used.");
  } catch (err) {
    importFail(err.message);
  } finally {
    fileBtn.disabled = false;
    fileBtn.textContent = "Read this file";
  }
});
