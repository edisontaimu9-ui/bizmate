// D4: number health card on the WhatsApp page (owner only).
// Quality, messaging limit, name status and number status come from Meta; the last
// message times and failed sends come from BizMate. Checked live on every page load.
import { apiFetch } from "./api.js";

const card = document.getElementById("health-card");
const pill = document.getElementById("health-pill");
const why = document.getElementById("health-why");
const rows = document.getElementById("health-rows");
const note = document.getElementById("health-note");
const refreshBtn = document.getElementById("health-refresh");

const LABEL = { green: "Healthy", yellow: "Needs a look", red: "Needs action", unknown: "Not checked yet" };

function when(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  return isNaN(d) ? "Never" : d.toLocaleString();
}

function addRow(label, value) {
  const r = document.createElement("div");
  r.className = "nh-row";
  const a = document.createElement("span");
  a.textContent = label;
  const b = document.createElement("span");
  b.textContent = value;
  r.appendChild(a);
  r.appendChild(b);
  rows.appendChild(r);
}

function render(h) {
  if (!h || !h.connected) {
    card.style.display = "none";
    return;
  }
  card.style.display = "block";
  const level = LABEL[h.level] ? h.level : "unknown";
  pill.textContent = "";
  const p = document.createElement("span");
  p.className = "nh-pill nh-" + level;
  p.textContent = LABEL[level];
  pill.appendChild(p);

  why.textContent = "";
  for (const r of h.reasons || []) {
    const li = document.createElement("li");
    li.textContent = r;
    why.appendChild(li);
  }

  const none = "Not reported by Meta";
  rows.textContent = "";
  addRow("Number", h.display_phone_number || h.phone_number_id || none);
  addRow("Display name", h.verified_name || none);
  addRow("Quality rating", h.quality_rating || none);
  addRow("Messaging limit", h.messaging_limit || none);
  addRow("Name status", h.name_status || none);
  addRow("Number status", h.number_status || none);
  addRow("Access token", h.token_ok === true ? "Working" : h.token_ok === false ? "Rejected" : "Not checked");
  addRow("Last customer message", when(h.last_inbound_at));
  addRow("Last message sent", when(h.last_send_at));
  addRow("Template sends failed, last day", `${h.failed_1d} of ${h.sends_1d}`);

  note.textContent = (h.error && h.token_ok !== false ? "Meta could not be reached just now: " + h.error + " Showing the last known result. " : "") +
    "Checked " + when(h.checked_at) + ". BizMate also rechecks about every 30 minutes and warns you in the bell and by push when the number turns red.";
}

async function load() {
  refreshBtn.disabled = true;
  try {
    render(await apiFetch("/api/whatsapp/health"));
  } catch (err) {
    card.style.display = "block";
    pill.textContent = "";
    why.textContent = "";
    rows.textContent = "";
    note.textContent = "Could not load number health: " + (err && err.message ? err.message : err);
  } finally {
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", load);
load();
// Saving or disconnecting changes the number: check again.
document.addEventListener("click", (e) => {
  const t = e.target;
  if (t && (t.id === "save-btn" || t.id === "disconnect-btn")) setTimeout(load, 2500);
});
