import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../index.html";
  else loadFlows();
});

const form = document.getElementById("flow-form");
const submitBtn = document.getElementById("submit-btn");
const formTitle = document.getElementById("form-title");
const cancelBtn = document.getElementById("cancel-edit");
const errorText = document.getElementById("error-text");
const listEl = document.getElementById("flow-list");
const emptyState = document.getElementById("empty-state");
const editIdField = document.getElementById("edit-id");
const stepsEl = document.getElementById("steps");

// Editor state. Targets use 1-based step numbers in the UI: blank = next step,
// 0 = end the flow. They are converted to 0-based indexes (-1 = end) on save.
let steps = [blankStep()];

function blankStep() {
  return { question: "", label: "", type: "text", choices: "", next: {}, goto: "", scores: {}, score_min: "", score_points: "" };
}

function renderSteps() {
  stepsEl.innerHTML = "";
  steps.forEach((s, i) => {
    const box = document.createElement("div");
    box.className = "item-card";
    box.style.cssText = "display:block;margin-bottom:8px";
    const isChoice = s.type === "choice";
    const choiceList = isChoice ? s.choices.split("\n").map((c) => c.trim()).filter(Boolean) : [];
    box.innerHTML = `
      <div class="item-title">Step ${i + 1}</div>
      <label>Question</label>
      <textarea rows="2" maxlength="400" data-f="question">${esc(s.question)}</textarea>
      <label>Save the answer as (e.g. Name)</label>
      <input type="text" maxlength="40" data-f="label" value="${esc(s.label)}" />
      <label>Answer type</label>
      <select data-f="type">
        <option value="text"${s.type === "text" ? " selected" : ""}>Free text</option>
        <option value="number"${s.type === "number" ? " selected" : ""}>Number</option>
        <option value="choice"${s.type === "choice" ? " selected" : ""}>Pick one (numbered list)</option>
      </select>
      ${isChoice ? `<label>Choices (one per line, 2 to 9)</label>
        <textarea rows="3" data-f="choices">${esc(s.choices)}</textarea>
        ${choiceList.map((c, ci) => `<label>If they pick "${esc(c)}", go to step (blank = next, 0 = finish)</label>
          <input type="number" min="0" data-next="${ci}" value="${esc(s.next[ci] ?? "")}" />
          <label>Points if they pick "${esc(c)}" (optional)</label>
          <input type="number" min="-100" max="100" data-score="${ci}" value="${esc(s.scores[ci] ?? "")}" />`).join("")}`
      : `<label>After this go to step (blank = next, 0 = finish)</label>
        <input type="number" min="0" data-f="goto" value="${esc(s.goto)}" />
        ${s.type === "number" ? `<label>Add points if the number is at least (optional)</label>
        <input type="number" data-f="score_min" value="${esc(s.score_min)}" />
        <label>Points to add</label>
        <input type="number" min="-100" max="100" data-f="score_points" value="${esc(s.score_points)}" />` : ""}`}
      <div class="item-actions"><button type="button" class="small-btn danger-btn" data-rm="1">Remove step</button></div>`;
    box.querySelectorAll("[data-f]").forEach((el) => {
      el.addEventListener("input", () => {
        s[el.dataset.f] = el.value;
        if (el.dataset.f === "type" || el.dataset.f === "choices") renderSteps();
      });
    });
    box.querySelectorAll("[data-score]").forEach((el) => {
      el.addEventListener("input", () => { s.scores[el.dataset.score] = el.value; });
    });
    box.querySelectorAll("[data-next]").forEach((el) => {
      el.addEventListener("input", () => { s.next[el.dataset.next] = el.value; });
    });
    box.querySelector("[data-rm]").addEventListener("click", () => {
      steps.splice(i, 1);
      if (!steps.length) steps.push(blankStep());
      renderSteps();
    });
    stepsEl.appendChild(box);
  });
}
document.getElementById("add-step").addEventListener("click", () => {
  if (steps.length >= 15) return showError("At most 15 steps");
  steps.push(blankStep());
  renderSteps();
});

const toIdx = (v) => (v === "" || v == null ? null : Number(v) - 1); // 0 -> -1 (end), 3 -> 2
const fromIdx = (v) => (v == null ? "" : String(Number(v) + 1));

function stepsPayload() {
  return steps.map((s) => {
    const out = { question: s.question, label: s.label, type: s.type };
    if (s.type === "choice") {
      out.choices = s.choices.split("\n").map((c) => c.trim()).filter(Boolean);
      out.scores = {};
      for (const [k, v] of Object.entries(s.scores)) if (v !== "" && Number(v)) out.scores[k] = Number(v);
      out.next = {};
      for (const [k, v] of Object.entries(s.next)) {
        const t = toIdx(v);
        if (t != null) out.next[k] = t;
      }
    } else {
      const g = toIdx(s.goto);
      if (g != null) out.goto = g;
      if (s.type === "number" && s.score_min !== "" && s.score_points !== "") {
        out.score_min = Number(s.score_min);
        out.score_points = Number(s.score_points);
      }
    }
    return out;
  });
}

async function loadFlows() {
  try {
    renderList(await apiFetch("/api/flows"));
  } catch (err) {
    showError(err.message);
  }
}

function renderList(flows) {
  listEl.innerHTML = "";
  emptyState.style.display = flows.length === 0 ? "block" : "none";
  for (const f of flows) {
    const card = document.createElement("div");
    card.className = "item-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${esc(f.name)}
          <span class="badge ${f.enabled ? "" : "off"}">${f.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <div class="item-meta">Starts on: ${esc((f.trigger_keywords || []).join(", "))} · ${(f.steps || []).length} steps · finished ${f.completions || 0} times</div>
        <div class="item-actions">
          <button class="small-btn secondary-btn" data-action="edit">Edit</button>
          <button class="small-btn secondary-btn" data-action="toggle">${f.enabled ? "Disable" : "Enable"}</button>
          <button class="small-btn danger-btn" data-action="delete">Delete</button>
        </div>
      </div>`;
    card.querySelector('[data-action="edit"]').addEventListener("click", () => startEdit(f));
    card.querySelector('[data-action="toggle"]').addEventListener("click", () => patch(f.id, { enabled: !f.enabled }));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => removeFlow(f));
    listEl.appendChild(card);
  }
}

function startEdit(f) {
  editIdField.value = f.id;
  document.getElementById("name").value = f.name;
  document.getElementById("triggers").value = (f.trigger_keywords || []).join(", ");
  document.getElementById("completion").value = f.completion_message;
  document.getElementById("hot").value = f.hot_threshold || 0;
  steps = (f.steps || []).map((s) => ({
    question: s.question,
    label: s.label || "",
    type: s.type,
    choices: (s.choices || []).join("\n"),
    next: Object.fromEntries(Object.entries(s.next || {}).map(([k, v]) => [k, fromIdx(v)])),
    goto: fromIdx(s.goto),
    scores: Object.fromEntries(Object.entries(s.scores || {}).map(([k, v]) => [k, String(v)])),
    score_min: s.score_min != null ? String(s.score_min) : "",
    score_points: s.score_points != null ? String(s.score_points) : "",
  }));
  if (!steps.length) steps = [blankStep()];
  renderSteps();
  formTitle.textContent = "Editing flow";
  submitBtn.textContent = "Save changes";
  cancelBtn.style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetForm() {
  form.reset();
  editIdField.value = "";
  steps = [blankStep()];
  renderSteps();
  formTitle.textContent = "Add flow";
  submitBtn.textContent = "Add";
  cancelBtn.style.display = "none";
}
cancelBtn.addEventListener("click", resetForm);

async function patch(id, body) {
  try {
    await apiFetch(`/api/flows/${id}`, { method: "PATCH", body });
    loadFlows();
  } catch (err) {
    showError(err.message);
  }
}

async function removeFlow(f) {
  if (!confirm("Delete this flow? Chats in progress will stop.")) return;
  try {
    await apiFetch(`/api/flows/${f.id}`, { method: "DELETE" });
    loadFlows();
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
      name: document.getElementById("name").value,
      trigger_keywords: document.getElementById("triggers").value,
      completion_message: document.getElementById("completion").value,
      hot_threshold: Number(document.getElementById("hot").value) || 0,
      steps: stepsPayload(),
    };
    const editId = editIdField.value;
    if (editId) await apiFetch(`/api/flows/${editId}`, { method: "PATCH", body: payload });
    else await apiFetch("/api/flows", { method: "POST", body: payload });
    resetForm();
    loadFlows();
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
function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

renderSteps();
