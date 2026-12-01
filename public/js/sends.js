import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const summaryEl = document.getElementById("sends-summary");
const listEl = document.getElementById("sends-list");
const errEl = document.getElementById("sends-error");
const refreshBtn = document.getElementById("sends-refresh");

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function label(s) {
  if (s.status === "failed" || s.deliveryStatus === "failed") return "failed";
  if (s.repliedAt) return "replied";
  if (s.deliveryStatus === "read") return "read";
  if (s.deliveryStatus === "delivered") return "delivered";
  if (s.deliveryStatus === "sent") return "sent";
  if (s.status === "accepted") return "accepted by Meta";
  return "pending";
}

function fmt(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString();
}

async function loadSends() {
  errEl.textContent = "";
  refreshBtn.disabled = true;
  try {
    const data = await apiFetch("/api/templates/sends");
    const sends = Array.isArray(data.sends) ? data.sends : [];
    const counts = {};
    for (const s of sends) counts[label(s)] = (counts[label(s)] || 0) + 1;
    summaryEl.textContent = sends.length
      ? `Last ${sends.length}: ` + Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ") + ". A reply means the contact messaged you within 3 days of the send."
      : "No sends yet.";
    listEl.innerHTML = "";
    for (const s of sends) {
      const who = s.customerName ? `${s.customerName} (${s.number})` : s.number || "unknown contact";
      const bill = s.billable === null ? "" : ` | billed: ${s.billable ? "yes" : "no"}${s.pricingCategory ? " (" + s.pricingCategory + ")" : ""}`;
      const times = [
        s.deliveredAt ? "delivered " + fmt(s.deliveredAt) : "",
        s.readAt ? "read " + fmt(s.readAt) : "",
        s.repliedAt ? "replied " + fmt(s.repliedAt) : "",
      ].filter(Boolean).join(" | ");
      const div = document.createElement("div");
      div.className = "res-row";
      div.innerHTML =
        `<strong>${escapeHtml(label(s))}</strong> | ${escapeHtml(s.templateName)} | ${escapeHtml(who)}<br>` +
        `<span class="tpl-meta">${escapeHtml(fmt(s.createdAt))}${times ? " | " + escapeHtml(times) : ""}${escapeHtml(bill)}</span>` +
        (s.error ? `<div class="tpl-reason">${escapeHtml(s.error)}</div>` : "");
      listEl.appendChild(div);
    }
  } catch (err) {
    summaryEl.textContent = "";
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", loadSends);
loadSends();
