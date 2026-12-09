import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { uploadFile } from "./upload.js";
import { fetchSegments, matchesSegment, fillSegmentSelect } from "./segments.js?v=2";

const MAX_RECIPIENTS = 1000;
const MAX_STEPS = 10;

let templates = [];
let contacts = [];
let sequences = [];
const selected = new Set();

const stepsBox = document.getElementById("steps-box");
const nameEl = document.getElementById("seq-name");
const createBtn = document.getElementById("create-btn");
const createErr = document.getElementById("create-error");
const createStatus = document.getElementById("create-status");
const formTitle = document.getElementById("form-title");
const cancelEditBtn = document.getElementById("cancel-edit");
let editingId = null;
let formNumber = ""; // D5: the number this sequence sends from ("" = default number)
const seqNumRow = document.getElementById("seq-number-row");
const seqNumEl = document.getElementById("seq-number");
let numbers = [];
let editingStop = true;
const enrollSeq = document.getElementById("enroll-seq");
const enrollSearch = document.getElementById("enroll-search");
const enrollSegment = document.getElementById("enroll-segment");
let segments = [];
const enrollCount = document.getElementById("enroll-count");
const enrollList = document.getElementById("enroll-contacts");
const enrollBtn = document.getElementById("enroll-btn");
const enrollErr = document.getElementById("enroll-error");
const enrollStatus = document.getElementById("enroll-status");
const seqsSummary = document.getElementById("seqs-summary");
const seqsErr = document.getElementById("seqs-error");
const seqsList = document.getElementById("seqs-list");
const seqsRefresh = document.getElementById("seqs-refresh");

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function errText(err) {
  return err && err.message ? err.message : String(err);
}
function fmtDelay(min) {
  if (min === 0) return "right away";
  if (min % 1440 === 0) return `${min / 1440} day(s)`;
  if (min % 60 === 0) return `${min / 60} hour(s)`;
  return `${min} min`;
}

if (getApps().length === 0) initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadAll();
});

// D5: the sequence's number. Shown only with two or more connected numbers.
async function loadNumbers() {
  try {
    const r = await apiFetch("/api/conversations/numbers");
    numbers = Array.isArray(r) ? r : [];
  } catch (err) {
    console.error(err);
    numbers = [];
  }
  if (!seqNumEl || !seqNumRow) return;
  seqNumEl.innerHTML = "";
  for (const n of numbers) {
    const o = document.createElement("option");
    o.value = n.is_default ? "" : n.id; // the default is sent as empty, same as before D5
    o.textContent = n.is_default ? `${n.label} (default)` : n.label;
    seqNumEl.appendChild(o);
  }
  seqNumEl.value = formNumber;
  seqNumRow.style.display = numbers.length > 1 ? "" : "none";
}

function numberLabel(id) {
  const n = numbers.find((x) => (id ? x.id === id : x.is_default));
  return n ? n.label : "";
}

async function loadTemplatesList() {
  try {
    const data = await apiFetch("/api/templates" + (formNumber ? "?number=" + encodeURIComponent(formNumber) : ""));
    templates = (Array.isArray(data.templates) ? data.templates : []).filter((t) => t.manualSendable);
  } catch (err) {
    templates = [];
    createErr.textContent = "Could not load templates: " + errText(err);
  }
}

if (seqNumEl) {
  seqNumEl.addEventListener("change", async () => {
    formNumber = seqNumEl.value;
    createErr.textContent = "";
    await loadTemplatesList();
    for (const box of stepsBox.children) fillTemplateSelect(box);
  });
}

async function loadAll() {
  await loadNumbers();
  await loadTemplatesList();
  if (stepsBox.children.length === 0) addStep();
  else for (const box of stepsBox.children) fillTemplateSelect(box);
  try {
    contacts = await apiFetch("/api/contacts");
  } catch (err) {
    contacts = [];
    enrollErr.textContent = "Could not load contacts: " + errText(err);
  }
  segments = await fetchSegments();
  fillSegmentSelect(enrollSegment, segments, contacts);
  renderPicker();
  await loadSequences();
}

// ---------- Step builder ----------

function fillTemplateSelect(box) {
  const sel = box.querySelector(".st-tpl");
  sel.innerHTML = "";
  if (templates.length === 0) {
    sel.innerHTML = '<option value="">No sendable templates</option>';
  } else {
    templates.forEach((t, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = `${t.name} (${t.language}, ${t.category.toLowerCase()})`;
      sel.appendChild(o);
    });
  }
  rebuildVars(box);
}

function varLabel(t, i) {
  if (i <= t.paramCount) return `{{${i}}}`;
  const b = (t.buttonVars || [])[i - t.paramCount - 1];
  return b ? `Link button "${b.text}" (end of ${b.url.replace("{{1}}", "")})` : `{{${i}}}`;
}

function rebuildVars(box) {
  const t = templates[Number(box.querySelector(".st-tpl").value)];
  const vars = box.querySelector(".st-vars");
  vars.innerHTML = "";
  if (!t) return;
  if (t.mediaHeader) {
    const kind = t.mediaHeader;
    const label = kind.toLowerCase();
    const accept = kind === "IMAGE" ? "image/jpeg,image/png" : kind === "DOCUMENT" ? "application/pdf" : "";
    const hb = document.createElement("div");
    hb.className = "hdr-row";
    hb.style.cssText = "display:flex;flex-direction:column;gap:6px;margin-bottom:10px";
    hb.innerHTML = `
      <strong>Header ${escapeHtml(label)} (required)</strong>
      <input class="hdr-url" type="url" placeholder="https:// link to the ${escapeHtml(label)}" />
      ${accept ? `<input class="hdr-file" type="file" accept="${accept}" />` : '<div class="tpl-meta">Videos cannot be uploaded here. Paste a public https link to an MP4 file (max 16 MB).</div>'}
      <div class="tpl-meta hdr-status"></div>
    `;
    vars.appendChild(hb);
    const urlEl = hb.querySelector(".hdr-url");
    const stEl = hb.querySelector(".hdr-status");
    urlEl.addEventListener("input", () => {
      hb.dataset.filename = "";
    });
    const fileEl = hb.querySelector(".hdr-file");
    if (fileEl) {
      fileEl.addEventListener("change", async () => {
        const f = fileEl.files && fileEl.files[0];
        if (!f) return;
        stEl.textContent = "Uploading...";
        try {
          urlEl.value = await uploadFile(f, "campaign");
          hb.dataset.filename = f.name || "";
          stEl.textContent = "Uploaded.";
        } catch (err) {
          stEl.textContent = errText(err);
        }
      });
    }
  }
  for (let i = 1; i <= t.totalVars; i++) {
    const row = document.createElement("div");
    row.className = "var-row";
    row.innerHTML = `
      <strong>${escapeHtml(varLabel(t, i))}</strong>
      <select class="var-mode">
        <option value="name">Contact name</option>
        <option value="field">Custom field</option>
        <option value="text">Fixed text</option>
      </select>
      <input class="var-value" type="text" style="display:none" />
      <input class="var-fallback" type="text" placeholder="If empty, use this (e.g. customer)" />
    `;
    vars.appendChild(row);
    const mode = row.querySelector(".var-mode");
    const value = row.querySelector(".var-value");
    const fb = row.querySelector(".var-fallback");
    const sync = () => {
      value.style.display = mode.value === "name" ? "none" : "";
      value.placeholder = mode.value === "field" ? "Custom field name, e.g. city" : "Text to send";
      fb.style.display = mode.value === "text" ? "none" : "";
    };
    mode.addEventListener("change", sync);
    sync();
  }
}

function renumber() {
  Array.from(stepsBox.children).forEach((box, i) => {
    box.querySelector(".st-title").textContent = `Step ${i + 1}`;
    box.querySelector(".st-delay-label").textContent =
      i === 0 ? "Wait before sending (counted from enrollment)" : "Wait after the previous step";
    box.querySelector(".st-remove").style.display = stepsBox.children.length > 1 ? "" : "none";
  });
}

function addStep() {
  if (stepsBox.children.length >= MAX_STEPS) {
    createErr.textContent = `At most ${MAX_STEPS} steps.`;
    return;
  }
  const box = document.createElement("div");
  box.className = "var-row";
  box.innerHTML = `
    <strong class="st-title"></strong>
    <select class="st-tpl"></select>
    <div class="st-vars"></div>
    <label class="st-delay-label"></label>
    <input class="st-delay" type="number" min="0" step="1" value="0" />
    <select class="st-unit">
      <option value="1">minutes</option>
      <option value="60">hours</option>
      <option value="1440">days</option>
    </select>
    <button type="button" class="st-remove">Remove step</button>
  `;
  stepsBox.appendChild(box);
  box.querySelector(".st-tpl").addEventListener("change", () => rebuildVars(box));
  box.querySelector(".st-remove").addEventListener("click", () => {
    box.remove();
    renumber();
  });
  fillTemplateSelect(box);
  renumber();
}

document.getElementById("add-step").addEventListener("click", () => {
  createErr.textContent = "";
  addStep();
});

function readStep(box, n) {
  const t = templates[Number(box.querySelector(".st-tpl").value)];
  if (!t) throw new Error(`Step ${n}: choose a template`);
  const variables = Array.from(box.querySelectorAll(".st-vars .var-row")).map((row, i) => {
    const mode = row.querySelector(".var-mode").value;
    const value = row.querySelector(".var-value").value.trim();
    if (mode !== "name" && !value) throw new Error(`Step ${n}: fill in the value for {{${i + 1}}}`);
    return { mode, value, fallback: row.querySelector(".var-fallback").value.trim() };
  });
  const amount = Number(box.querySelector(".st-delay").value);
  const delayMinutes = Math.round(amount * Number(box.querySelector(".st-unit").value));
  if (!Number.isFinite(delayMinutes) || delayMinutes < 0 || delayMinutes > 60 * 24 * 60) {
    throw new Error(`Step ${n}: wait must be between 0 and 60 days`);
  }
  let headerMedia = null;
  if (t.mediaHeader) {
    const hb = box.querySelector(".hdr-row");
    const url = hb ? hb.querySelector(".hdr-url").value.trim() : "";
    if (!/^https:\/\//i.test(url)) {
      throw new Error(`Step ${n}: add a header ${t.mediaHeader.toLowerCase()}: an https link or an uploaded file`);
    }
    headerMedia = { url, filename: hb.dataset.filename || "" };
  }
  return { templateName: t.name, language: t.language, delayMinutes, variables, headerMedia };
}

createBtn.addEventListener("click", async () => {
  createErr.textContent = "";
  createStatus.textContent = "";
  const name = nameEl.value.trim();
  if (!name) {
    createErr.textContent = "Give the sequence a name.";
    return;
  }
  let steps;
  try {
    steps = Array.from(stepsBox.children).map((box, i) => readStep(box, i + 1));
  } catch (err) {
    createErr.textContent = errText(err);
    return;
  }
  createBtn.disabled = true;
  try {
    if (editingId) {
      await apiFetch("/api/sequences/update", { method: "POST", body: { sequenceId: editingId, name, stopOnReply: editingStop, steps, numberId: formNumber } });
      createStatus.textContent = `Updated "${name}".`;
    } else {
      await apiFetch("/api/sequences", { method: "POST", body: { name, stopOnReply: true, steps, numberId: formNumber } });
      createStatus.textContent = `Saved "${name}" with ${steps.length} step(s).`;
    }
    resetForm();
    await loadSequences();
  } catch (err) {
    createErr.textContent = errText(err);
  } finally {
    createBtn.disabled = false;
  }
});

function resetForm() {
  editingId = null;
  editingStop = true;
  nameEl.value = "";
  stepsBox.innerHTML = "";
  addStep();
  formTitle.textContent = "New sequence";
  createBtn.textContent = "Save sequence";
  cancelEditBtn.style.display = "none";
}

cancelEditBtn.addEventListener("click", () => {
  createErr.textContent = "";
  createStatus.textContent = "";
  resetForm();
});

async function startEdit(q) {
  createErr.textContent = "";
  // D5: load the templates of the number this sequence sends from before filling the steps.
  const qNumber = q.numberId || "";
  if (qNumber !== formNumber) {
    formNumber = qNumber;
    if (seqNumEl) seqNumEl.value = formNumber;
    await loadTemplatesList();
  }
  createStatus.textContent = "";
  editingId = q.id;
  editingStop = q.stopOnReply !== false;
  nameEl.value = q.name;
  stepsBox.innerHTML = "";
  const missing = [];
  for (const s of q.steps) {
    addStep();
    const box = stepsBox.lastElementChild;
    const idx = templates.findIndex((t) => t.name === s.templateName && t.language === s.language);
    if (idx < 0) {
      missing.push(s.templateName);
    } else {
      box.querySelector(".st-tpl").value = String(idx);
      rebuildVars(box);
      if (s.headerMedia && s.headerMedia.url) {
        const hb = box.querySelector(".hdr-row");
        if (hb) {
          hb.querySelector(".hdr-url").value = s.headerMedia.url;
          hb.dataset.filename = s.headerMedia.filename || "";
        }
      }
      const rows = box.querySelectorAll(".st-vars .var-row");
      (s.variables || []).forEach((v, i) => {
        const row = rows[i];
        if (!row || !v) return;
        const mode = row.querySelector(".var-mode");
        mode.value = v.mode;
        mode.dispatchEvent(new Event("change"));
        row.querySelector(".var-value").value = v.value || "";
        row.querySelector(".var-fallback").value = v.fallback || "";
      });
    }
    const m = Number(s.delayMinutes) || 0;
    const unit = m > 0 && m % 1440 === 0 ? 1440 : m > 0 && m % 60 === 0 ? 60 : 1;
    box.querySelector(".st-delay").value = String(m / unit);
    box.querySelector(".st-unit").value = String(unit);
  }
  formTitle.textContent = "Edit sequence";
  createBtn.textContent = "Save changes";
  cancelEditBtn.style.display = "";
  if (missing.length) createErr.textContent = `Template not found, choose another for: ${missing.join(", ")}`;
  formTitle.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------- Enroll ----------

function shownContacts() {
  const q = enrollSearch.value.trim().toLowerCase();
  const seg = enrollSegment.value ? segments.find((s) => s.id === enrollSegment.value) : null;
  return contacts.filter((c) => {
    if (c.opt_in_status !== "opted_in") return false;
    if (seg && !matchesSegment(c, seg)) return false;
    if (!q) return true;
    return ((c.name || "") + " " + c.whatsapp_number).toLowerCase().includes(q);
  });
}

function updateCount() {
  const optedIn = contacts.filter((c) => c.opt_in_status === "opted_in").length;
  enrollCount.textContent = `${selected.size} selected (max ${MAX_RECIPIENTS}). ${optedIn} contact(s) are opted in out of ${contacts.length}.`;
}

function renderPicker() {
  const shown = shownContacts();
  enrollList.innerHTML = "";
  if (shown.length === 0) enrollList.innerHTML = '<div class="page-subtitle">No opted-in contacts match.</div>';
  for (const c of shown) {
    const row = document.createElement("label");
    row.className = "pick-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selected.has(c.id);
    cb.addEventListener("change", () => {
      if (cb.checked) {
        if (selected.size >= MAX_RECIPIENTS) {
          cb.checked = false;
          enrollErr.textContent = `At most ${MAX_RECIPIENTS} contacts per enrollment.`;
          return;
        }
        selected.add(c.id);
      } else selected.delete(c.id);
      updateCount();
    });
    const span = document.createElement("span");
    span.textContent = `${c.name || "(no name)"} | ${c.whatsapp_number}`;
    row.appendChild(cb);
    row.appendChild(span);
    enrollList.appendChild(row);
  }
  updateCount();
}

enrollSearch.addEventListener("input", renderPicker);
enrollSegment.addEventListener("change", renderPicker);
document.getElementById("enroll-select-shown").addEventListener("click", () => {
  enrollErr.textContent = "";
  for (const c of shownContacts()) {
    if (selected.size >= MAX_RECIPIENTS) {
      enrollErr.textContent = `Stopped at ${MAX_RECIPIENTS} contacts.`;
      break;
    }
    selected.add(c.id);
  }
  renderPicker();
});
document.getElementById("enroll-clear").addEventListener("click", () => {
  selected.clear();
  renderPicker();
});

enrollBtn.addEventListener("click", async () => {
  enrollErr.textContent = "";
  enrollStatus.textContent = "";
  const sequenceId = enrollSeq.value;
  if (!sequenceId) {
    enrollErr.textContent = "Choose a sequence first.";
    return;
  }
  const ids = [...selected];
  if (ids.length === 0) {
    enrollErr.textContent = "Select at least one contact.";
    return;
  }
  const seq = sequences.find((q) => q.id === sequenceId);
  if (!window.confirm(`Enroll ${ids.length} contact(s) in "${seq ? seq.name : "this sequence"}"?\n\nMeta bills each message sent. You can stop waiting contacts later.`)) return;
  enrollBtn.disabled = true;
  try {
    const r = await apiFetch("/api/sequences/enroll", { method: "POST", body: { sequenceId, contactIds: ids } });
    enrollStatus.textContent = `Enrolled ${r.enrolled}. Already enrolled: ${r.alreadyEnrolled}. Not opted in: ${r.notOptedIn}.`;
    selected.clear();
    renderPicker();
    await loadSequences();
  } catch (err) {
    enrollErr.textContent = errText(err);
  } finally {
    enrollBtn.disabled = false;
  }
});

// ---------- Sequences list ----------

async function loadSequences() {
  seqsErr.textContent = "";
  seqsRefresh.disabled = true;
  try {
    const data = await apiFetch("/api/sequences");
    sequences = Array.isArray(data.sequences) ? data.sequences : [];
    seqsSummary.textContent = sequences.length
      ? "Sends run every 5 minutes, at most 5 messages per run across scheduled sends and sequences."
      : "No sequences yet.";
    seqsList.innerHTML = "";
    const prev = enrollSeq.value;
    enrollSeq.innerHTML = sequences.length
      ? sequences.map((q) => `<option value="${escapeHtml(q.id)}">${escapeHtml(q.name)}</option>`).join("")
      : '<option value="">No sequences yet</option>';
    if (prev && sequences.some((q) => q.id === prev)) enrollSeq.value = prev;
    for (const q of sequences) {
      const stepsText = q.steps.map((s) => `${s.position}. ${s.templateName} (${fmtDelay(s.delayMinutes)})`).join(" | ");
      const c = q.counts || {};
      const parts = ["active", "sending", "completed", "stopped", "failed"].filter((k) => c[k]).map((k) => `${k} ${c[k]}`);
      const div = document.createElement("div");
      div.className = "res-row";
      div.innerHTML =
        `<strong>${escapeHtml(q.name)}</strong><br>` +
        `<span class="tpl-meta">${escapeHtml(stepsText)}</span><br>` +
        (numbers.length > 1 ? `<span class="tpl-meta">Sends from: ${escapeHtml(numberLabel(q.numberId) || "default number")}</span><br>` : "") +
        `<span class="tpl-meta">${escapeHtml(parts.length ? parts.join(", ") : "No contacts enrolled")}</span>`;
      if (c.active) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = `Stop ${c.active} waiting`;
        b.addEventListener("click", () => stopSeq(q));
        div.appendChild(b);
      }
      const row = document.createElement("div");
      row.className = "btn-row";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => startEdit(q));
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "Delete";
      del.addEventListener("click", () => deleteSeq(q));
      row.appendChild(edit);
      row.appendChild(del);
      div.appendChild(row);
      seqsList.appendChild(div);
    }
  } catch (err) {
    seqsSummary.textContent = "";
    seqsErr.textContent = errText(err);
  } finally {
    seqsRefresh.disabled = false;
  }
}

async function stopSeq(q) {
  if (!window.confirm(`Stop ${q.counts.active} waiting contact(s) in "${q.name}"? Messages already picked up cannot be recalled.`)) return;
  seqsErr.textContent = "";
  try {
    await apiFetch("/api/sequences/stop", { method: "POST", body: { sequenceId: q.id } });
  } catch (err) {
    seqsErr.textContent = errText(err);
  }
  loadSequences();
}

async function deleteSeq(q) {
  const waiting = (q.counts && q.counts.active) || 0;
  const extra = waiting ? `\n\n${waiting} waiting contact(s) will be stopped.` : "";
  if (!window.confirm(`Delete "${q.name}"?${extra}\n\nThis cannot be undone.`)) return;
  seqsErr.textContent = "";
  try {
    await apiFetch("/api/sequences/delete", { method: "POST", body: { sequenceId: q.id } });
    if (editingId === q.id) resetForm();
  } catch (err) {
    seqsErr.textContent = errText(err);
  }
  loadSequences();
}

seqsRefresh.addEventListener("click", loadSequences);
