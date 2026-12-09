// Segments card on the Contacts page: create, preview and delete saved segments.
import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { fetchSegments, matchesSegment, countOptedIn, describeRules, hasPurchaseData } from "./segments.js?v=2";

if (!getApps().length) initializeApp(firebaseConfig);

const nameEl = document.getElementById("seg-name");
const tagsEl = document.getElementById("seg-tags");
const keyEl = document.getElementById("seg-field-key");
const valEl = document.getElementById("seg-field-value");
const previewEl = document.getElementById("seg-preview");
const saveBtn = document.getElementById("seg-save");
const errEl = document.getElementById("seg-error");
const listEl = document.getElementById("seg-list");
const buyBoxEl = document.getElementById("seg-purchase");
const boughtEl = document.getElementById("seg-bought");
const spentEl = document.getElementById("seg-spent");
const lastEl = document.getElementById("seg-last");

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
  const rules = { tags, fields };
  // F6: purchase rules, only when the purchase inputs are on the page and filled in
  const purchase = {};
  if (boughtEl && boughtEl.value) purchase.bought = boughtEl.value;
  if (spentEl && spentEl.value !== "" && Number(spentEl.value) >= 0) purchase.spent_over = Number(spentEl.value);
  if (lastEl && lastEl.value) purchase.last_before = lastEl.value;
  if (Object.keys(purchase).length) rules.purchase = purchase;
  return rules;
}

const emptyRules = (r) => r.tags.length === 0 && r.fields.length === 0 && !r.purchase;

function updatePreview() {
  const rules = readRules();
  if (emptyRules(rules)) {
    previewEl.textContent = "Add at least one tag, a custom field name and value, or a purchase rule.";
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
  if (buyBoxEl) buyBoxEl.style.display = hasPurchaseData(contacts) ? "block" : "none"; // F6: only with orders on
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
  if (emptyRules(rules)) {
    errEl.textContent = "Add at least one tag, a custom field name and value, or a purchase rule.";
    return;
  }
  try {
    await apiFetch("/api/segments", { method: "POST", body: { name, tags: rules.tags, fields: rules.fields, purchase: rules.purchase } });
    nameEl.value = "";
    tagsEl.value = "";
    keyEl.value = "";
    valEl.value = "";
    if (boughtEl) boughtEl.value = "";
    if (spentEl) spentEl.value = "";
    if (lastEl) lastEl.value = "";
  } catch (err) {
    errEl.textContent = errText(err);
  }
  await load();
});

for (const el of [tagsEl, keyEl, valEl, boughtEl, spentEl, lastEl]) if (el) el.addEventListener("input", updatePreview);

onAuthStateChanged(getAuth(), (user) => {
  if (user) load();
});
