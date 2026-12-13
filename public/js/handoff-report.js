import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J2: handoff and escalation card on the Team page (owner and manager). Text goes in with textContent.
const $ = (id) => document.getElementById(id);
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function duration(sec) {
  if (sec === null || sec === undefined) return "n/a";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${String(m % 60).padStart(2, "0")} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}

function tile(value, label) {
  const t = el("div", undefined, "ar-tile");
  t.append(el("b", String(value)), el("span", label));
  return t;
}

function render() {
  const t = data.totals;
  $("hr-tiles").replaceChildren(
    tile(data.waiting.count, "Waiting now"),
    tile(t.handoffs, "Handoffs"),
    tile(t.pickedUp, "Picked up"),
    tile(t.neverPickedUp, "Never picked up"),
    tile(duration(t.medianPickupSeconds), "Median pickup"),
    tile(t.within5minPct === null ? "n/a" : `${t.within5minPct}%`, "Within 5 min"),
    tile(t.stepIns, "Staff step ins"),
    tile(t.autoReturned, "Auto returned")
  );
  const g = el("div", undefined, "ar-grid");
  for (const r of data.reasons) g.append(el("span", r.label), el("span", String(r.count)));
  $("hr-reasons").replaceChildren(data.reasons.length ? g : el("div", "No handoffs in this range.", "tm-sub"));
  const oldest = data.waiting.oldest ? ` Longest wait now: ${duration((Date.now() - new Date(data.waiting.oldest)) / 1000)}.` : "";
  $("hr-note").textContent = `${data.from} to ${data.to}.${oldest} History starts from the J1 update.${data.truncated ? " Very busy range: pick a shorter one for exact numbers." : ""}`;
  $("hr-csv").disabled = false;
}

async function load() {
  $("hr-error").textContent = "";
  $("hr-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/handoffs?days=${encodeURIComponent($("hr-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("hr-csv").disabled = true;
    $("hr-tiles").replaceChildren();
    $("hr-reasons").replaceChildren();
    $("hr-error").textContent = err && err.message ? err.message : String(err);
    $("hr-error").classList.add("visible");
  }
}

// Only dates, numbers and our own fixed labels, so no cell can start a spreadsheet formula.
$("hr-csv").addEventListener("click", () => {
  if (!data) return;
  const rows = [["Day", "Handoffs", "Picked up", "Never picked up", "Staff step ins"]];
  for (const d of data.days) rows.push([d.day, d.handoffs, d.pickedUp, d.neverPickedUp, d.stepIns]);
  rows.push([], ["Reason", "Count"], ...data.reasons.map((r) => [`"${r.label}"`, r.count]));
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-handoffs-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("hr-range").addEventListener("change", load);
$("hr-refresh").addEventListener("click", load);
load();
