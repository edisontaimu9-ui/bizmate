// Segments card on the Contacts page: create, preview and delete saved segments.
import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { fetchSegments, matchesSegment, countOptedIn, describeRules } from "./segments.js?v=1";

if (!getApps().length) initializeApp(firebaseConfig);

const nameEl = document.getElementById("seg-name");
const tagsEl = document.getElementById("seg-tags");
const keyEl = document.getElementById("seg-field-key");
const valEl = document.getElementById("seg-field-value");
const previewEl = document.getElementById("seg-preview");
const saveBtn = document.getElementById("seg-save");
const errEl = document.getElementById("seg-error");
const listEl = document.getElementById("seg-list");

let contacts = [];
let segments = [];

function errText(err) {
  return err && err.message ? err.message : String(err);
}

function readRules() {
  const tags = [];
  for (const t of tagsEl.value.split(",")) {
    const tag = t.trim().toLowerCase().replace(/\s+/g, " ");
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  const fields = [];
  const key = keyEl.value.trim();
  const value = valEl.value.trim();
  if (key && value) fields.push({ key, value });
  return { tags, fields };
}

function updatePreview() {
  const rules = readRules();
  if (rules.tags.length === 0 && rules.fields.length === 0) {
    previewEl.textContent = "Add at least one tag, or a custom field name and value.";
    return;
  }
  const n = countOptedIn(contacts, { rules });
  previewEl.textContent = `Matches ${n} opted-in contact(s) right now.`;
}

function renderList() {
  listEl.innerHTML = "";
  if (segments.length === 0) {
    const d = document.createElement("div");
    d.className = "page-subtitle";
    d.textContent = "No saved segments yet.";
    listEl.appendChild(d);
    return;
  }
  for (const s of segments) {
    const row = document.createElement("div");
    row.className = "page-subtitle";
    row.textContent = `${s.name}: ${describeRules(s.rules)} (${countOptedIn(contacts, s)} opted in)`;
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (!window.confirm(`Delete segment "${s.name}"?`)) return;
      errEl.textContent = "";
      try {
        await apiFetch("/api/segments/delete", { method: "POST", body: { segmentId: s.id } });
      } catch (err) {
        errEl.textContent = errText(err);
      }
      await load();
    });
    listEl.appendChild(row);
    listEl.appendChild(del);
  }
}

async function load() {
  try {
    contacts = await apiFetch("/api/contacts");
  } catch (err) {
    contacts = [];
    errEl.textContent = "Could not load contacts: " + errText(err);
  }
  segments = await fetchSegments();
  renderList();
  updatePreview();
}

saveBtn.addEventListener("click", async () => {
  errEl.textContent = "";
  const name = nameEl.value.trim();
  const rules = readRules();
  if (!name) {
    errEl.textContent = "Give the segment a name.";
    return;
  }
  if (rules.tags.length === 0 && rules.fields.length === 0) {
    errEl.textContent = "Add at least one tag, or a custom field name and value.";
    return;
  }
  try {
    await apiFetch("/api/segments", { method: "POST", body: { name, tags: rules.tags, fields: rules.fields } });
    nameEl.value = "";
    tagsEl.value = "";
    keyEl.value = "";
    valEl.value = "";
  } catch (err) {
    errEl.textContent = errText(err);
  }
  await load();
});

for (const el of [tagsEl, keyEl, valEl]) el.addEventListener("input", updatePreview);

onAuthStateChanged(getAuth(), (user) => {
  if (user) load();
});
