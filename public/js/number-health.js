// D4: number health card on the WhatsApp page (owner only).
// Quality, messaging limit, name status and number status come from Meta; the last
// message times and failed sends come from BizMate. Checked live on every page load.
// Visuals (quality gauge, messaging limit ladder, sends bar, status dots) are drawn from the
// same fields with plain DOM and CSS. They are display only: the level comes from the Worker.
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

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

// "3 min ago", "5 h ago", "2 days ago". Empty when there is no usable time.
function ago(iso) {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (isNaN(t)) return "";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return mins + " min ago";
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return hrs + " h ago";
  return Math.round(hrs / 24) + " days ago";
}

const QUALITY_POS = { RED: 100 / 6, YELLOW: 50, GREEN: 500 / 6 };
const TIERS = ["50", "250", "1K", "10K", "100K", "Unlimited"];

function tierIndex(h) {
  let key = null;
  const m = String(h.messaging_limit_tier || "").toUpperCase().match(/^TIER_(\d+K?|UNLIMITED)$/);
  if (m) key = m[1];
  else if (h.messaging_limit) {
    const l = String(h.messaging_limit);
    const m2 = l.match(/^(\d+K?) a day$/i);
    key = m2 ? m2[1].toUpperCase() : /^unlimited$/i.test(l) ? "UNLIMITED" : null;
  }
  if (!key) return -1;
  if (key === "UNLIMITED") return TIERS.length - 1;
  return TIERS.indexOf(key);
}

function nameTone(v) {
  const s = String(v || "").toUpperCase();
  if (!s) return "";
  if (s === "APPROVED" || s === "AVAILABLE_WITHOUT_REVIEW") return "g";
  if (s === "DECLINED") return "r";
  if (s === "PENDING_REVIEW" || s === "EXPIRED") return "y";
  return "";
}

function numberTone(v) {
  const s = String(v || "").toUpperCase();
  if (!s) return "";
  if (s === "CONNECTED") return "g";
  if (["DISCONNECTED", "RESTRICTED", "BANNED", "DELETED"].includes(s)) return "r";
  return "y";
}

function qualityBlock(h) {
  const q = String(h.quality_rating || "").toUpperCase();
  const b = el("div", "nh-block");
  const cap = el("div", "nh-cap");
  cap.appendChild(el("span", "", "Quality rating"));
  cap.appendChild(el("b", "", h.quality_rating || "Not reported by Meta"));
  b.appendChild(cap);
  const wrap = el("div", "nh-gwrap");
  wrap.setAttribute("role", "img");
  wrap.setAttribute("aria-label", "Quality rating: " + (h.quality_rating || "not reported by Meta"));
  const g = el("div", "nh-gauge");
  g.appendChild(el("i"));
  g.appendChild(el("i"));
  g.appendChild(el("i"));
  wrap.appendChild(g);
  if (QUALITY_POS[q] !== undefined) {
    const mk = el("span", "nh-marker");
    mk.style.left = QUALITY_POS[q] + "%";
    wrap.appendChild(mk);
  }
  b.appendChild(wrap);
  const sc = el("div", "nh-scale");
  sc.appendChild(el("span", "", "Red"));
  sc.appendChild(el("span", "", "Yellow"));
  sc.appendChild(el("span", "", "Green"));
  b.appendChild(sc);
  return b;
}

function limitBlock(h) {
  const idx = tierIndex(h);
  if (idx < 0) return null;
  const b = el("div", "nh-block");
  const cap = el("div", "nh-cap");
  cap.appendChild(el("span", "", "Messaging limit (new customers per day)"));
  cap.appendChild(el("b", "", h.messaging_limit || ""));
  b.appendChild(cap);
  const lad = el("div", "nh-ladder");
  lad.setAttribute("role", "img");
  lad.setAttribute("aria-label", "Messaging limit step " + (idx + 1) + " of " + TIERS.length + ": " + (h.messaging_limit || ""));
  TIERS.forEach((t, i) => {
    const st = el("div", "nh-step" + (i < idx ? " on" : "") + (i === idx ? " cur" : ""));
    st.appendChild(el("i"));
    st.appendChild(el("span", "", t));
    lad.appendChild(st);
  });
  b.appendChild(lad);
  return b;
}

function sendsBlock(h) {
  const total = Number(h.sends_1d) || 0;
  const failed = Math.min(Number(h.failed_1d) || 0, total);
  const b = el("div", "nh-block");
  const cap = el("div", "nh-cap");
  cap.appendChild(el("span", "", "Template sends, last day"));
  cap.appendChild(el("b", "", total ? failed + " failed of " + total : "None"));
  b.appendChild(cap);
  const bar = el("div", "nh-bar");
  if (total) {
    const ok = el("span", "ok");
    ok.style.width = ((total - failed) / total) * 100 + "%";
    bar.appendChild(ok);
    if (failed) {
      const bad = el("span", "bad");
      bad.style.width = (failed / total) * 100 + "%";
      bar.appendChild(bad);
    }
  }
  b.appendChild(bar);
  return b;
}

function drawVisuals(h) {
  let box = document.getElementById("health-visuals");
  if (!box) {
    box = el("div", "nh-vis");
    box.id = "health-visuals";
    rows.parentNode.insertBefore(box, rows);
  }
  box.textContent = "";
  box.appendChild(qualityBlock(h));
  const lim = limitBlock(h);
  if (lim) box.appendChild(lim);
  box.appendChild(sendsBlock(h));
}

function clearVisuals() {
  const box = document.getElementById("health-visuals");
  if (box) box.textContent = "";
}

function addRow(label, value, tone, extra) {
  const r = document.createElement("div");
  r.className = "nh-row";
  const a = document.createElement("span");
  a.textContent = label;
  const b = document.createElement("span");
  if (tone) b.appendChild(el("i", "nh-dot " + tone));
  b.appendChild(document.createTextNode(value));
  if (extra) b.appendChild(el("small", "nh-ago", extra));
  r.appendChild(a);
  r.appendChild(b);
  rows.appendChild(r);
}

function render(h) {
  if (!h || !h.connected) {
    clearVisuals();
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
  drawVisuals(h);
  rows.textContent = "";
  addRow("Number", h.display_phone_number || h.phone_number_id || none);
  addRow("Display name", h.verified_name || none);
  addRow("Quality rating", h.quality_rating || none);
  addRow("Messaging limit", h.messaging_limit || none);
  addRow("Name status", h.name_status || none, nameTone(h.name_status));
  addRow("Number status", h.number_status || none, numberTone(h.number_status));
  addRow("Access token", h.token_ok === true ? "Working" : h.token_ok === false ? "Rejected" : "Not checked", h.token_ok === true ? "g" : h.token_ok === false ? "r" : "");
  addRow("Last customer message", when(h.last_inbound_at), "", ago(h.last_inbound_at));
  addRow("Last message sent", when(h.last_send_at), "", ago(h.last_send_at));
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
    clearVisuals();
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
