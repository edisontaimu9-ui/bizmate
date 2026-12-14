import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { sourceText, firstChannelOf, SOURCE_NAMES, CHANNEL_NAMES } from "./source.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else load();
});

const listEl = document.getElementById("lead-list");
const emptyState = document.getElementById("empty-state");
const errorText = document.getElementById("error-text");
const sourceFilterEl = document.getElementById("source-filter");
const channelFilterEl = document.getElementById("channel-filter");
let allRows = [];

async function load() {
  try {
    allRows = await apiFetch("/api/leads");
    buildFilters();
    render(allRows);
  } catch (err) {
    errorText.textContent = err.message;
    errorText.classList.add("visible");
  }
}

// E4: filters list only what exists among the leads.
function buildFilters() {
  const types = [...new Set(allRows.map((r) => r.first_source).filter(Boolean))].sort();
  sourceFilterEl.innerHTML = `<option value="">All sources</option>` + types.map((t) => `<option value="${esc(t)}">${esc(SOURCE_NAMES[t] || t)}</option>`).join("");
  const chans = [...new Set(allRows.map(firstChannelOf).filter(Boolean))].sort();
  channelFilterEl.innerHTML = `<option value="">All channels</option>` + chans.map((t) => `<option value="${esc(t)}">${esc(CHANNEL_NAMES[t] || t)}</option>`).join("");
}
function applyFilters() {
  render(allRows.filter((r) => (!sourceFilterEl.value || r.first_source === sourceFilterEl.value) && (!channelFilterEl.value || firstChannelOf(r) === channelFilterEl.value)));
}
sourceFilterEl.addEventListener("change", applyFilters);
channelFilterEl.addEventListener("change", applyFilters);

function render(rows) {
  listEl.innerHTML = "";
  emptyState.style.display = rows.length === 0 ? "block" : "none";
  for (const r of rows) {
    const answers = Object.entries(r.collected || {}).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(" · ");
    const card = document.createElement("div");
    card.className = "item-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${esc(r.name || (r.whatsapp_number ? "+" + r.whatsapp_number : "Website visitor"))}
          <span class="badge ${r.lead_status === "hot" ? "" : "off"}">${esc(r.lead_status)} · ${esc(r.lead_score)}</span>
        </div>
        <div class="item-meta">${esc(r.lead_flow || "")}${r.name && r.whatsapp_number ? " · +" + esc(r.whatsapp_number) : ""}</div>
        <div class="item-meta">${esc(sourceText(firstChannelOf(r), r.first_source, r.first_source_details))}</div>
        <div class="item-desc">${answers}</div>
        <div class="item-actions">
          ${r.conversation_id ? `<a class="small-btn secondary-btn" href="conversation.html?id=${encodeURIComponent(r.conversation_id)}">Open chat</a>` : ""}
        </div>
      </div>`;
    listEl.appendChild(card);
  }
}

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// J12: every lead as a CSV (the list above shows the newest 200 and the filters). The server builds the file
// with the same safety rules as the other exports (formula prefix, quotes, CRLF) and notes the download in Team activity.
const csvBtn = document.getElementById("leads-csv");
const csvNote = document.getElementById("leads-csv-note");
csvBtn.addEventListener("click", async () => {
  csvBtn.disabled = true;
  csvNote.textContent = "Preparing...";
  try {
    const d = await apiFetch("/api/leads/export");
    const url = URL.createObjectURL(new Blob(["\uFEFF", d.csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = d.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    csvNote.textContent = `Saved ${d.count} lead(s)${d.truncated ? " (the first 5000 only, hot leads first)" : ""}. The filters above are not applied. Times are Malawi time.`;
  } catch (err) {
    csvNote.textContent = err && err.message ? err.message : String(err);
  }
  csvBtn.disabled = false;
});
