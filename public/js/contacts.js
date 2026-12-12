// Small CSV reader for contact imports. Handles quoted fields, doubled quotes,
// newlines inside quotes, a BOM, and comma, semicolon or tab separators.
function parseCsv(text) {
  const s = String(text ?? "").replace(/^﻿/, "");
  const firstLine = s.split(/\r?\n/, 1)[0] || "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuote = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuote = !inQuote;
    else if (!inQuote && ch in counts) counts[ch]++;
  }
  const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];

  const rows = [];
  let row = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += c;
    } else if (c === '"') {
      inQ = true;
    } else if (c === delim) {
      row.push(cur);
      cur = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

const PHONE = ["phone", "phonenumber", "number", "whatsapp", "whatsappnumber", "mobile", "mobilenumber", "cell", "cellphone", "tel", "telephone", "contact", "contactnumber"];
const NAME = ["name", "fullname", "customer", "customername", "contactname"];
const TAGS = ["tags", "tag", "labels", "label"];

const normHeader = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Returns column indexes (-1 when not found).
function detectColumns(headers) {
  const norm = headers.map(normHeader);
  const find = (list) => norm.findIndex((h) => list.includes(h));
  return { phone: find(PHONE), name: find(NAME), tags: find(TAGS), first: norm.indexOf("firstname"), last: norm.indexOf("lastname") };
}

// Turns data rows into the objects the import route expects. Columns that are
// not phone, name or tags become custom fields, keyed by their header.
function buildRows(dataRows, headers, cols) {
  const used = new Set([cols.phone, cols.name, cols.tags, cols.first, cols.last]);
  return dataRows.map((r) => {
    const cell = (i) => (i >= 0 && i < r.length ? String(r[i]).trim() : "");
    let name = cell(cols.name);
    if (!name) name = [cell(cols.first), cell(cols.last)].filter(Boolean).join(" ");
    const customFields = {};
    headers.forEach((h, i) => {
      const key = String(h).trim();
      if (!used.has(i) && key && cell(i)) customFields[key] = cell(i);
    });
    return {
      whatsappNumber: cell(cols.phone),
      name,
      tags: cell(cols.tags).split(/[;|,]/).map((t) => t.trim()).filter(Boolean),
      customFields,
    };
  });
}
import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { sourceText, firstChannelOf, SOURCE_NAMES, CHANNEL_NAMES } from "./source.js";
import { matchesPurchase, hasPurchaseData } from "./segments.js?v=2";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadContacts();
});

const listEl = document.getElementById("contact-list");
const countEl = document.getElementById("contact-count");
const emptyEl = document.getElementById("empty-state");
const searchEl = document.getElementById("search");
const consentFilterEl = document.getElementById("consent-filter");
const tagFilterEl = document.getElementById("tag-filter");
const sourceFilterEl = document.getElementById("source-filter");
const buyBoxEl = document.getElementById("buy-filters"); // F6: shown only when the contacts carry purchase numbers
const buyFilterEl = document.getElementById("buy-filter");
const spentFilterEl = document.getElementById("spent-filter");
const lastFilterEl = document.getElementById("last-filter");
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
    buyBoxEl.style.display = hasPurchaseData(contacts) ? "flex" : "none";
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
  rebuildSourceFilter();
}

// E4: the filter lists only the sources that exist among the contacts (plus "Not known").
function rebuildSourceFilter() {
  const current = sourceFilterEl.value;
  const types = [...new Set(contacts.map((c) => c.first_source).filter(Boolean))].sort();
  const opts = [`<option value="">All sources</option>`, ...types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(SOURCE_NAMES[t] || t)}</option>`)];
  if (contacts.some((c) => !c.first_source)) opts.push(`<option value="__none">Not known</option>`);
  sourceFilterEl.innerHTML = opts.join("");
  sourceFilterEl.value = [...types, "__none"].includes(current) ? current : "";
}

function matches(c) {
  const q = searchEl.value.trim().toLowerCase().replace(/^\+/, "");
  if (q && !`${c.name || ""} ${c.whatsapp_number || ""}`.toLowerCase().includes(q)) return false;
  if (consentFilterEl.value && (c.opt_in_status || "unknown") !== consentFilterEl.value) return false;
  if (tagFilterEl.value && !(c.tags || []).includes(tagFilterEl.value)) return false;
  if (sourceFilterEl.value === "__none" ? c.first_source : sourceFilterEl.value && c.first_source !== sourceFilterEl.value) return false;
  // F6: bought, never bought, spent over, last order before (the same rules as a segment)
  if (buyBoxEl.style.display !== "none") {
    const p = {};
    if (buyFilterEl.value) p.bought = buyFilterEl.value;
    if (spentFilterEl.value !== "" && Number(spentFilterEl.value) >= 0) p.spent_over = Number(spentFilterEl.value);
    if (lastFilterEl.value) p.last_before = lastFilterEl.value;
    if (Object.keys(p).length && !matchesPurchase(c, p)) return false;
  }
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
    <div class="conv-preview">${escapeHtml(sourceText(firstChannelOf(c), c.first_source, c.first_source_details))}</div>
    ${(c.other_channels || []).length ? `<div class="conv-preview">Also on: ${escapeHtml(c.other_channels.map((x) => CHANNEL_NAMES[x] || x).join(", "))}</div>` : ""}
    ${(c.order_count || 0) > 0 ? `<div class="conv-preview">${escapeHtml(`${c.order_count} order${c.order_count === 1 ? "" : "s"} · spent ${Number(c.total_spent || 0).toLocaleString("en-GB", { maximumFractionDigits: 2 })} · last order ${new Date(c.last_order_at).toLocaleDateString("en-GB", { timeZone: "Africa/Blantyre", dateStyle: "medium" })}`)}</div>` : ""}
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
sourceFilterEl.addEventListener("change", render);
buyFilterEl.addEventListener("change", render);
spentFilterEl.addEventListener("input", render);
lastFilterEl.addEventListener("change", render);


// ---- CSV import
const importFileEl = document.getElementById("import-file");
const importConsentEl = document.getElementById("import-consent");
const importTagEl = document.getElementById("import-tag");
const importReadBtn = document.getElementById("import-read");
const importMapEl = document.getElementById("import-map");
const importStatusEl = document.getElementById("import-status");

const IMPORT_BATCH = 15;
const IMPORT_MAX_ROWS = 5000;

function columnOptions(headers, selected) {
  return (
    `<option value="-1">(none)</option>` +
    headers.map((h, i) => `<option value="${i}"${i === selected ? " selected" : ""}>${escapeHtml(h || `Column ${i + 1}`)}</option>`).join("")
  );
}

// Excel drops the leading zero of phone numbers stored as numbers
// (0881234567 becomes 881234567). A 9 digit number cell in the phone column
// gets its 0 back. Text cells and other columns are never changed.
function fixExcelPhones(data, numeric, col) {
  return data.map((row, i) => {
    const v = String(row[col] ?? "");
    if (!(numeric[i] && numeric[i][col] && /^\d{9}$/.test(v))) return row;
    const copy = row.slice();
    copy[col] = "0" + v;
    return copy;
  });
}

importReadBtn.addEventListener("click", async () => {
  importStatusEl.textContent = "Reading file...";
  importMapEl.innerHTML = "";
  const file = importFileEl.files && importFileEl.files[0];
  if (!file) {
    importStatusEl.textContent = "Choose a CSV or Excel file first.";
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    importStatusEl.textContent = "That file is over 5 MB. Split it into smaller files.";
    return;
  }
  const ext = String((file.name.match(/\.([^.]+)$/) || [])[1] || "").toLowerCase();
  if (ext === "xls" || ext === "xlsb") {
    importStatusEl.textContent = "Old Excel formats (.xls, .xlsb) are not supported. Save the file as .xlsx or CSV and try again.";
    return;
  }
  const isXlsx = ext === "xlsx" || ext === "xlsm";
  let all;
  try {
    if (isXlsx) {
      const { readXlsx } = await import("./xlsx-reader.js?v=1");
      all = await readXlsx(await file.arrayBuffer());
    } else {
      all = parseCsv(await readFileText(file));
    }
  } catch (err) {
    const m = err && err.message ? err.message : String(err);
    importStatusEl.textContent = isXlsx ? m : `Could not read that file: ${m}`;
    return;
  }
  if (all.length < 2) {
    importStatusEl.textContent = "The file needs a header row and at least one contact.";
    return;
  }
  const headers = all[0].map((h) => String(h).trim());
  const data = all.slice(1);
  const numeric = all.numeric ? all.numeric.slice(1) : null; // Excel only: which cells were plain numbers
  if (data.length > IMPORT_MAX_ROWS) {
    importStatusEl.textContent = `That file has ${data.length} rows. The limit is ${IMPORT_MAX_ROWS} per file.`;
    return;
  }
  const cols = detectColumns(headers);
  importStatusEl.textContent = "";
  importMapEl.innerHTML = `
    <p>${data.length} rows found. Check the columns:</p>
    <label>Phone column</label>
    <select id="import-phone-col">${columnOptions(headers, cols.phone)}</select>
    <label>Name column</label>
    <select id="import-name-col">${columnOptions(headers, cols.name)}</select>
    <button type="button" id="import-go">Import ${data.length} contacts</button>
  `;
  document.getElementById("import-go").addEventListener("click", (e) => {
    const phone = Number(document.getElementById("import-phone-col").value);
    if (phone < 0) {
      importStatusEl.textContent = "Choose the phone column first.";
      return;
    }
    const chosen = { ...cols, phone, name: Number(document.getElementById("import-name-col").value) };
    runImport(e.currentTarget, headers, numeric ? fixExcelPhones(data, numeric, phone) : data, chosen);
  });
});

async function runImport(btn, headers, data, cols) {
  const rows = buildRows(data, headers, cols);
  const hasConsent = importConsentEl.checked;
  const extraTags = importTagEl.value;
  const totals = { created: 0, updated: 0, invalid: [], failed: [] };
  btn.disabled = true;
  importReadBtn.disabled = true;
  let stopped = null;
  try {
    for (let i = 0; i < rows.length; i += IMPORT_BATCH) {
      const r = await apiFetch("/api/contacts/import", {
        method: "POST",
        body: { rows: rows.slice(i, i + IMPORT_BATCH), hasConsent, extraTags },
      });
      totals.created += r.created;
      totals.updated += r.updated;
      r.invalid.forEach((k) => totals.invalid.push(i + k + 2)); // +2: header is row 1
      r.failed.forEach((k) => totals.failed.push(i + k + 2));
      importStatusEl.textContent = `Imported ${Math.min(i + IMPORT_BATCH, rows.length)} of ${rows.length}...`;
    }
  } catch (err) {
    stopped = err.message;
  }
  const list = (a) => (a.length > 10 ? `${a.slice(0, 10).join(", ")} and ${a.length - 10} more` : a.join(", "));
  let msg = `${totals.created} added, ${totals.updated} updated.`;
  if (totals.invalid.length) msg += ` Skipped ${totals.invalid.length} with an invalid phone number (file rows ${list(totals.invalid)}).`;
  if (totals.failed.length) msg += ` ${totals.failed.length} failed (file rows ${list(totals.failed)}).`;
  if (stopped) msg += ` Stopped early: ${stopped}. Importing the same file again is safe, because existing numbers are only updated.`;
  importStatusEl.textContent = msg;
  btn.disabled = false;
  importReadBtn.disabled = false;
  await loadContacts();
}

function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const timer = setTimeout(() => reject(new Error("reading the file timed out")), 15000);
    reader.onload = () => { clearTimeout(timer); resolve(String(reader.result || "")); };
    reader.onerror = () => { clearTimeout(timer); reject(reader.error || new Error("could not read the file")); };
    reader.readAsText(file);
  });
}

window.addEventListener("error", (e) => { importStatusEl.textContent = `Error: ${e.message}`; });
window.addEventListener("unhandledrejection", (e) => {
  importStatusEl.textContent = `Error: ${e.reason && e.reason.message ? e.reason.message : e.reason}`;
});
importStatusEl.textContent = "Import ready. Choose a file, then tap Read file.";

// I5a, I5c: CSV downloads. The server builds the file, the BOM is added here for Excel.
const exportStatus = document.getElementById("export-status");
function exportButton(id, path, noun) {
  const button = document.getElementById(id);
  button.addEventListener("click", async () => {
    button.disabled = true;
    exportStatus.textContent = "Preparing...";
    try {
      const d = await apiFetch(path);
      const url = URL.createObjectURL(new Blob(["\uFEFF", d.csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = d.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      exportStatus.textContent = `Downloaded ${d.count} ${noun}.${d.truncated ? " Only the newest 5000 are included." : ""}`;
    } catch (err) {
      exportStatus.textContent = err.message;
    }
    button.disabled = false;
  });
}
exportButton("export-csv", "/api/contacts/export", "contacts");
exportButton("export-chats", "/api/contacts/chats-export", "chats");
