import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const rangeEl = document.getElementById("an-range");
const refreshBtn = document.getElementById("an-refresh");
const summaryEl = document.getElementById("an-summary");
const errEl = document.getElementById("an-error");
const tplEl = document.getElementById("an-templates");
const dayEl = document.getElementById("an-days");

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function rate(r) {
  return r === null || r === undefined ? "" : ` (${r}%)`;
}

function line(s) {
  return (
    `sent ${s.sent} | delivered ${s.delivered}${rate(s.deliveredRate)} | read ${s.read}${rate(s.readRate)}` +
    ` | replied ${s.replied}${rate(s.replyRate)} | failed ${s.failed}`
  );
}

function fillRows(el, rows, titleOf) {
  el.innerHTML = "";
  if (!rows.length) {
    el.innerHTML = '<div class="page-subtitle">No sends in this range.</div>';
    return;
  }
  for (const r of rows) {
    const div = document.createElement("div");
    div.className = "res-row";
    div.innerHTML = `<strong>${escapeHtml(titleOf(r))}</strong><br><span class="tpl-meta">${escapeHtml(line(r))}</span>`;
    el.appendChild(div);
  }
}

async function loadAnalytics() {
  errEl.textContent = "";
  refreshBtn.disabled = true;
  try {
    const data = await apiFetch(`/api/templates/analytics?days=${encodeURIComponent(rangeEl.value)}`);
    const t = data.totals || {};
    summaryEl.textContent = t.total
      ? `Last ${data.days} days, ${t.total} send attempts: ${line(t)}. Delivered and replied are out of sent, read is out of delivered. Contacts with read receipts off never show as read. A reply means the contact messaged within 3 days of the send. Days use Malawi time.`
      : `No sends in the last ${data.days} days.`;
    fillRows(tplEl, Array.isArray(data.byTemplate) ? data.byTemplate : [], (r) => r.templateName);
    fillRows(dayEl, Array.isArray(data.byDay) ? data.byDay : [], (r) => r.day);
  } catch (err) {
    summaryEl.textContent = "";
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", loadAnalytics);
rangeEl.addEventListener("change", loadAnalytics);
loadAnalytics();
