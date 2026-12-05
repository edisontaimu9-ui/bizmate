import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { fetchSegments, matchesSegment, fillSegmentSelect } from "./segments.js?v=1";
import { uploadFile } from "./upload.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadAll();
});

const pickedNumber = () => (window.bizmateNumber && window.bizmateNumber.get()) || "";
const CHUNK = 5; // matches the server limit per request
const MAX_RECIPIENTS = 1000; // selection, also what Schedule accepts
const SEND_NOW_MAX = 100; // Send now runs from this page, so it stays small. Bigger lists: Schedule.

const listEl = document.getElementById("tpl-list");
const countEl = document.getElementById("tpl-count");
const errorEl = document.getElementById("tpl-error");
const searchEl = document.getElementById("search");
const statusEl = document.getElementById("status-filter");
const refreshBtn = document.getElementById("refresh-btn");

const sendTplEl = document.getElementById("send-template");
const sendNoteEl = document.getElementById("send-note");
const sendVarsEl = document.getElementById("send-vars");
const sendPreviewEl = document.getElementById("send-preview");
const sendTagEl = document.getElementById("send-tag");
const sendSearchEl = document.getElementById("send-search");
const sendSegEl = document.getElementById("send-segment");
let segments = [];
const sendCountEl = document.getElementById("send-count");
const sendContactsEl = document.getElementById("send-contacts");
const sendBtn = document.getElementById("send-btn");
const sendErrorEl = document.getElementById("send-error");
const sendStatusEl = document.getElementById("send-status");
const sendResultsEl = document.getElementById("send-results");

let templates = [];
let contacts = [];
const selected = new Set();
// Read by schedule.js at click time (function declarations below are hoisted).
window.bizmateSendState = { selected, get contacts() { return contacts; }, get template() { return currentTemplate(); }, readVars: () => readVars(), readHeaderMedia: () => readHeaderMedia() };

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// D5: another number picked, so the list shows that number's Business Account templates.
window.addEventListener("tpl-number-change", () => { loadTemplates(); });

async function loadAll() {
  await Promise.all([loadTemplates(), loadContacts()]);
}

async function loadContacts() {
  try {
    contacts = await apiFetch("/api/contacts");
  } catch (err) {
    contacts = [];
    sendErrorEl.textContent = "Could not load contacts: " + (err && err.message ? err.message : err);
  }
  rebuildTagFilter();
  segments = await fetchSegments();
  fillSegmentSelect(sendSegEl, segments, contacts);
  renderPicker();
}

async function loadTemplates() {
  errorEl.textContent = "";
  countEl.textContent = "Loading templates from Meta...";
  refreshBtn.disabled = true;
  try {
    const n = pickedNumber();
    const data = await apiFetch("/api/templates" + (n ? "?number=" + encodeURIComponent(n) : ""));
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
  rebuildTemplateSelect();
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
    const note =
      t.status === "APPROVED" && !t.manualSendable
        ? `<div class="tpl-meta">Cannot be sent from BizMate yet: it ${escapeHtml(t.manualUnsupportedReason || t.unsupportedReason)}</div>`
        : t.status === "APPROVED" && t.mediaHeader
          ? `<div class="tpl-meta">Media template: send it from the Send panel with a ${escapeHtml(t.mediaHeader.toLowerCase())} link or upload when you send it, schedule it or use it in a sequence step.</div>`
          : "";
    card.innerHTML = `
      <div class="tpl-head">
        <div class="tpl-name">${escapeHtml(t.name)}</div>
        <span class="chip st-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
      </div>
      <div class="tpl-meta">${escapeHtml(t.category)} | ${escapeHtml(t.language)} | ${t.totalVars} variable(s)</div>
      ${t.header ? `<div class="tpl-body"><strong>${escapeHtml(t.header)}</strong></div>` : ""}
      <div class="tpl-body">${escapeHtml(t.body)}</div>
      ${t.footer ? `<div class="tpl-meta">${escapeHtml(t.footer)}</div>` : ""}
      ${buttons ? `<div class="tpl-buttons">${buttons}</div>` : ""}
      ${note}
      ${!t.editable && ["APPROVED", "REJECTED", "PAUSED"].includes(t.status) && t.editableReason ? `<div class="tpl-meta">Edit in Meta: ${escapeHtml(t.editableReason)}</div>` : ""}
      ${t.rejectedReason ? `<div class="tpl-reason">Rejected: ${escapeHtml(t.rejectedReason)}</div>` : ""}
    `;
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => deleteTemplate(t, delBtn));
    card.appendChild(delBtn);
    if (t.editable) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.textContent = t.status === "REJECTED" ? "Fix and resubmit" : "Edit";
      editBtn.addEventListener("click", () => window.dispatchEvent(new CustomEvent("tpl-edit", { detail: t })));
      card.appendChild(editBtn);
    }
    listEl.appendChild(card);
  }
}

// Deletes this one language of the template at Meta. The server refuses while a
// scheduled send or a running sequence still uses the name.
async function deleteTemplate(t, btn) {
  if (!window.confirm(`Delete "${t.name}" (${t.language})? This removes it at Meta and cannot be undone. The name may stay locked for a while.`)) return;
  errorEl.textContent = "";
  btn.disabled = true;
  try {
    await apiFetch("/api/templates/delete", { method: "POST", body: { name: t.name, id: t.id, numberId: pickedNumber() } });
    await loadAll();
  } catch (err) {
    errorEl.textContent = err && err.message ? err.message : String(err);
    btn.disabled = false;
  }
}

searchEl.addEventListener("input", render);
statusEl.addEventListener("change", render);
refreshBtn.addEventListener("click", loadAll);

// ---------- Send panel ----------

function currentTemplate() {
  const idx = sendTplEl.value;
  if (idx === "") return null;
  const sendable = templates.filter((t) => t.manualSendable);
  return sendable[Number(idx)] || null;
}

function rebuildTemplateSelect() {
  const sendable = templates.filter((t) => t.manualSendable);
  sendTplEl.innerHTML = "";
  if (sendable.length === 0) {
    sendTplEl.innerHTML = '<option value="">No sendable templates</option>';
  } else {
    sendable.forEach((t, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = `${t.name} (${t.language}, ${t.category.toLowerCase()})`;
      sendTplEl.appendChild(o);
    });
  }
  onTemplateChange();
}

function onTemplateChange() {
  const t = currentTemplate();
  sendVarsEl.innerHTML = "";
  sendNoteEl.textContent = "";
  if (!t) {
    sendPreviewEl.style.display = "none";
    return;
  }
  if (t.category === "UTILITY") {
    sendNoteEl.textContent = "This is a utility template. Do not use it for promotions, Meta can reclassify it as marketing and bill it differently.";
  }
  if (t.mediaHeader) {
    const kind = t.mediaHeader;
    const label = kind.toLowerCase();
    const accept = kind === "IMAGE" ? "image/jpeg,image/png" : kind === "DOCUMENT" ? "application/pdf" : "video/mp4";
    const box = document.createElement("div");
    box.className = "hdr-row";
    box.style.cssText = "display:flex;flex-direction:column;gap:6px;margin-bottom:10px";
    box.innerHTML = `
      <strong>Header ${escapeHtml(label)} (required)</strong>
      <input class="hdr-url" type="url" placeholder="https:// link to the ${escapeHtml(label)}" />
      ${accept ? `<input class="hdr-file" type="file" accept="${accept}" />` : ""}
      ${kind === "VIDEO" ? '<div class="tpl-meta">MP4 only, up to 16 MB. Upload it or paste a public https link.</div>' : ""}
      <div class="tpl-meta hdr-status"></div>
    `;
    sendVarsEl.appendChild(box);
    const urlEl = box.querySelector(".hdr-url");
    const stEl = box.querySelector(".hdr-status");
    urlEl.addEventListener("input", () => {
      box.dataset.filename = "";
    });
    const fileEl = box.querySelector(".hdr-file");
    if (fileEl) {
      fileEl.addEventListener("change", async () => {
        const f = fileEl.files && fileEl.files[0];
        if (!f) return;
        stEl.textContent = "Uploading...";
        try {
          urlEl.value = await uploadFile(f, "campaign");
          box.dataset.filename = f.name || "";
          stEl.textContent = "Uploaded.";
        } catch (err) {
          stEl.textContent = err && err.message ? err.message : String(err);
        }
      });
    }
  }
  for (let i = 1; i <= t.totalVars; i++) {
    const row = document.createElement("div");
    row.className = "var-row";
    row.dataset.i = String(i);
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
    sendVarsEl.appendChild(row);
    const mode = row.querySelector(".var-mode");
    const value = row.querySelector(".var-value");
    const fb = row.querySelector(".var-fallback");
    const sync = () => {
      value.style.display = mode.value === "name" ? "none" : "";
      value.placeholder = mode.value === "field" ? "Custom field name, e.g. city" : "Text to send";
      fb.style.display = mode.value === "text" ? "none" : "";
      updatePreview();
    };
    mode.addEventListener("change", sync);
    value.addEventListener("input", updatePreview);
    fb.addEventListener("input", updatePreview);
    sync();
  }
  updatePreview();
}

function varLabel(t, i) {
  if (i <= t.paramCount) return `{{${i}}}`;
  const b = (t.buttonVars || [])[i - t.paramCount - 1];
  return b ? `Link button "${b.text}" (end of ${b.url.replace("{{1}}", "")})` : `{{${i}}}`;
}

function readVars() {
  return Array.from(sendVarsEl.querySelectorAll(".var-row")).map((row) => ({
    mode: row.querySelector(".var-mode").value,
    value: row.querySelector(".var-value").value.trim(),
    fallback: row.querySelector(".var-fallback").value.trim(),
  }));
}

function readHeaderMedia() {
  const box = sendVarsEl.querySelector(".hdr-row");
  if (!box) return null;
  const url = box.querySelector(".hdr-url").value.trim();
  if (!url) return null;
  return { url, filename: box.dataset.filename || "" };
}

function updatePreview() {
  const t = currentTemplate();
  if (!t) {
    sendPreviewEl.style.display = "none";
    return;
  }
  const vars = readVars();
  const text = t.body.replace(/\{\{(\d+)\}\}/g, (m, n) => {
    const v = vars[Number(n) - 1];
    if (!v) return m;
    if (v.mode === "text") return v.value || "[text]";
    if (v.mode === "field") return `[${v.value || "field"}]`;
    return "[name]";
  });
  sendPreviewEl.textContent = "Preview: " + text;
  sendPreviewEl.style.display = "";
}

function rebuildTagFilter() {
  const tags = new Set();
  for (const c of contacts) for (const t of c.tags || []) tags.add(t);
  sendTagEl.innerHTML =
    '<option value="">All tags</option>' +
    [...tags].sort().map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
}

function shownContacts() {
  const tag = sendTagEl.value;
  const seg = sendSegEl.value ? segments.find((s) => s.id === sendSegEl.value) : null;
  const q = sendSearchEl.value.trim().toLowerCase();
  return contacts.filter((c) => {
    if (c.opt_in_status !== "opted_in") return false;
    if (seg && !matchesSegment(c, seg)) return false;
    if (tag && !(c.tags || []).includes(tag)) return false;
    if (!q) return true;
    return ((c.name || "") + " " + c.whatsapp_number).toLowerCase().includes(q);
  });
}

function renderPicker() {
  const shown = shownContacts();
  const optedIn = contacts.filter((c) => c.opt_in_status === "opted_in").length;
  sendContactsEl.innerHTML = "";
  if (shown.length === 0) {
    sendContactsEl.innerHTML = '<div class="page-subtitle">No opted-in contacts match.</div>';
  }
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
          sendErrorEl.textContent = `At most ${MAX_RECIPIENTS} recipients per run.`;
          return;
        }
        selected.add(c.id);
      } else selected.delete(c.id);
      updateCount(optedIn);
    });
    const span = document.createElement("span");
    span.textContent = `${c.name || "(no name)"} | ${c.whatsapp_number}`;
    row.appendChild(cb);
    row.appendChild(span);
    sendContactsEl.appendChild(row);
  }
  updateCount(optedIn);
}

function updateCount(optedIn) {
  sendCountEl.textContent = `${selected.size} selected (max ${MAX_RECIPIENTS}; Send now up to ${SEND_NOW_MAX}, use Schedule for more). ${optedIn} contact(s) are opted in out of ${contacts.length}.`;
}

sendTplEl.addEventListener("change", onTemplateChange);
sendTagEl.addEventListener("change", renderPicker);
sendSegEl.addEventListener("change", renderPicker);
sendSearchEl.addEventListener("input", renderPicker);
document.getElementById("send-select-shown").addEventListener("click", () => {
  sendErrorEl.textContent = "";
  for (const c of shownContacts()) {
    if (selected.size >= MAX_RECIPIENTS) {
      sendErrorEl.textContent = `Stopped at ${MAX_RECIPIENTS} recipients.`;
      break;
    }
    selected.add(c.id);
  }
  renderPicker();
});
document.getElementById("send-clear").addEventListener("click", () => {
  selected.clear();
  renderPicker();
});

function addResult(r) {
  const div = document.createElement("div");
  div.className = `res-row res-${r.outcome}`;
  const who = r.name ? `${r.name} (${r.number})` : r.number || r.contactId;
  div.textContent = `${who}: ${r.outcome}. ${r.detail}`;
  sendResultsEl.appendChild(div);
}

sendBtn.addEventListener("click", async () => {
  sendErrorEl.textContent = "";
  sendResultsEl.innerHTML = "";
  const t = currentTemplate();
  if (!t) {
    sendErrorEl.textContent = "Choose a template first.";
    return;
  }
  const vars = readVars();
  for (let i = 0; i < vars.length; i++) {
    if (vars[i].mode !== "name" && !vars[i].value) {
      sendErrorEl.textContent = `Fill in the value for {{${i + 1}}}.`;
      return;
    }
  }
  const hm = readHeaderMedia();
  if (t.mediaHeader && (!hm || !/^https:\/\//i.test(hm.url))) {
    sendErrorEl.textContent = `Add a header ${t.mediaHeader.toLowerCase()}: an https link or an uploaded file.`;
    return;
  }
  const ids = [...selected];
  if (ids.length === 0) {
    sendErrorEl.textContent = "Select at least one contact.";
    return;
  }
  if (ids.length > SEND_NOW_MAX) {
    sendErrorEl.textContent = `Send now is limited to ${SEND_NOW_MAX} contacts so this page stays open until it finishes. You selected ${ids.length}: use Schedule below, it runs on the server and you can close the app.`;
    return;
  }
  const ok = window.confirm(
    `Send "${t.name}" to ${ids.length} contact(s)?\n\nMeta bills each message and this page cannot show the price. This cannot be undone.`
  );
  if (!ok) return;

  sendBtn.disabled = true;
  let accepted = 0, failed = 0, skipped = 0;
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      sendStatusEl.textContent = `Sending ${Math.min(i + CHUNK, ids.length)} of ${ids.length}...`;
      const data = await apiFetch("/api/templates/send", {
        method: "POST",
        body: { templateName: t.name, language: t.language, contactIds: chunk, variables: vars, headerMedia: hm, numberId: pickedNumber() },
      });
      let chunkAccepted = 0, chunkFailed = 0;
      for (const r of data.results || []) {
        addResult(r);
        if (r.outcome === "accepted") { accepted++; chunkAccepted++; }
        else if (r.outcome === "failed") { failed++; chunkFailed++; }
        else skipped++;
      }
      if (chunkFailed > 0 && chunkAccepted === 0) {
        sendErrorEl.textContent = "Stopped: a whole batch failed. Read the errors below before trying again.";
        break;
      }
    }
  } catch (err) {
    sendErrorEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    sendBtn.disabled = false;
    sendStatusEl.textContent = `Done. Accepted by Meta: ${accepted}. Failed: ${failed}. Skipped: ${skipped}.`;
  }
});
