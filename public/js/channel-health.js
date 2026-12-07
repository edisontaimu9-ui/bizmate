import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// E11b: one health row per channel on the Channels page. Owner and manager only (the API
// answers 403 to agents). All text goes in with textContent.

const $ = (id) => document.getElementById(id);
const rowsEl = $("hl-rows");
const errEl = $("hl-error");
const TZ = "Africa/Blantyre";
const LEVELS = { green: "OK", yellow: "Look at it", red: "Needs action", unknown: "Not checked yet", off: "Not set up" };
const COLORS = { green: "#1a7f37", yellow: "#b7791f", red: "#c62828", unknown: "#777", off: "#999" };

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// "5 min ago", "3 h ago", "2 d ago", then the date. Empty value gives "none in 90 days" style text from the caller.
export function ago(iso, nowMs = Date.now()) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((nowMs - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 8 ? `${d} d ago` : fmt.format(new Date(t));
}

function line(grid, label, value) {
  grid.append(el("span", label), el("span", value));
}

function render(data) {
  rowsEl.replaceChildren();
  for (const c of data.channels) {
    const box = el("div", undefined, "hl-row");
    box.style.cssText = "padding:10px 0;border-top:1px solid var(--border,#ddd)";
    const head = el("div", c.label);
    head.style.fontWeight = "600";
    const pill = el("span", LEVELS[c.level] || c.level);
    pill.style.cssText = `margin-left:8px;font-size:12px;font-weight:600;color:${COLORS[c.level] || "#777"}`;
    head.append(pill);
    box.append(head);

    for (const r of c.reasons || []) {
      const p = el("div", r, "set-hint");
      p.style.margin = "4px 0 0";
      box.append(p);
    }
    if (c.connected || c.level === "unknown") {
      const grid = el("div");
      grid.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:2px 12px;font-size:13px;margin-top:6px";
      if (c.channel !== "web" || c.enabled) {
        line(grid, "Credential", c.credential_valid === true ? "valid" : c.credential_valid === false ? "rejected" : "not known");
      }
      if (c.channel === "whatsapp" && Array.isArray(c.numbers)) {
        for (const n of c.numbers) line(grid, n.number || "Number", n.checked_at ? `checked ${ago(n.checked_at)}` : "not checked yet");
      }
      if (c.channel === "telegram" && c.username) line(grid, "Bot", `@${c.username}`);
      line(grid, "Last message received", ago(c.last_inbound_at) || "none in 90 days");
      line(grid, "Last reply sent", ago(c.last_reply_at) || "none in 90 days");
      if (c.failed_send_tracked) {
        line(grid, "Failed sends, 7 days", String(c.failed_sends_7d || 0));
        line(grid, "Last failed send", ago(c.last_failed_send_at) || "none in 7 days");
        if (c.last_failed_send_error) line(grid, "Its reason", c.last_failed_send_error);
      } else if (c.channel === "telegram") {
        line(grid, "Failed sends", "not recorded");
        if (c.pending_updates) line(grid, "Waiting for BizMate", String(c.pending_updates));
        if (c.last_delivery_error_at) line(grid, "Last delivery problem", `${ago(c.last_delivery_error_at)}${c.last_delivery_error ? `: ${c.last_delivery_error}` : ""}`);
      } else {
        line(grid, "Failed sends", "not recorded");
      }
      box.append(grid);
    }
    rowsEl.append(box);
  }
}

async function load() {
  errEl.textContent = "";
  errEl.classList.remove("visible");
  try {
    render(await apiFetch("/api/channels/health"));
  } catch (err) {
    rowsEl.replaceChildren();
    errEl.textContent = err && err.message ? err.message : String(err);
    errEl.classList.add("visible");
  }
}

$("hl-refresh").addEventListener("click", load);
load();
