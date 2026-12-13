import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J6: campaign report card on the Team page (owner and manager). Text goes in with textContent.
const $ = (id) => document.getElementById(id);
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function tile(value, label) {
  const t = el("div", undefined, "ar-tile");
  t.append(el("b", String(value)), el("span", label));
  return t;
}

const STAGES = { not_sent: "Not sent", delivery: "Delivery failed", stopped: "Stopped" };
const pc = (v) => (v === null || v === undefined ? "-" : `${v}%`);
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Blantyre", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const short = (id) => String(id || "").slice(0, 8);

function block(title, sub, rows) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (sub) box.append(el("div", sub, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

function funnel(m) {
  return [
    ["Messages", String(m.total)],
    ["Accepted by Meta", String(m.sent)],
    ["Delivered", `${m.delivered} (${pc(m.delivered_rate)})`],
    ["Read", `${m.read} (${pc(m.read_rate)})`],
    ["Replied", `${m.replied} (${pc(m.reply_rate)})`],
    ["Failed", `${m.failed} (${pc(m.failed_rate)})`],
  ];
}

function reasonRows(list, prefix) {
  return list.slice(0, 3).map((r) => [`${prefix}: ${r.reason}`, String(r.n)]);
}

function render() {
  const t = data.totals;
  $("cr6-tiles").replaceChildren(
    tile(t.total, "Messages"),
    tile(pc(t.delivered_rate), "Delivered"),
    tile(pc(t.read_rate), "Read"),
    tile(pc(t.reply_rate), "Replied"),
    tile(t.failed, "Failed")
  );
  const o = data.origin;
  const parts = [block("Where the messages came from", "Template messages sent in the range.", [
    ["Scheduled batches", `${o.batch.total} (${pc(o.batch.delivered_rate)} delivered, ${o.batch.failed} failed)`],
    ["Sequences", `${o.sequence.total} (${pc(o.sequence.delivered_rate)} delivered, ${o.sequence.failed} failed)`],
    ["Not assigned", `${o.other.total} (${pc(o.other.delivered_rate)} delivered, ${o.other.failed} failed)`],
  ])];

  parts.push(el("div", "Scheduled batches", "tm-name"));
  if (!data.batches.length) parts.push(el("div", "No batches scheduled in this range.", "tm-sub"));
  for (const b of data.batches) {
    const rows = [
      ["Contacts", String(b.contacts)],
      ["Waiting to send", String(b.waiting)],
      ["Not sent", `${b.failed} failed, ${b.skipped} skipped, ${b.cancelled} cancelled`],
    ];
    if (b.tracked) rows.push(...funnel(b.messages));
    else rows.push(["Messages", `${b.accepted} accepted by Meta before delivery tracking by batch started`]);
    rows.push(...reasonRows(b.not_sent_reasons, "Not sent"), ...reasonRows(b.delivery_reasons, "Delivery failed"));
    parts.push(block(`${b.template || "Template"} · ${when(b.run_at)}`, `Batch ${short(b.batch_id)}`, rows));
  }

  parts.push(el("div", "Sequences", "tm-name"));
  if (!data.sequences.length) parts.push(el("div", "No sequence activity in this range.", "tm-sub"));
  for (const s of data.sequences) {
    const rows = [
      ["Enrolled in range", String(s.enrolled)],
      ["Still going", String(s.going)],
      ["Completed", String(s.completed)],
      ["Stopped: contact replied", String(s.replied_stop)],
      ["Stopped: other", String(s.stopped_other)],
      ["Failed", String(s.failed)],
      ...funnel(s.messages),
    ];
    for (const st of s.steps) rows.push([`Step ${st.position === null ? "?" : st.position}: ${st.template}`, `${st.sent} sent, ${st.delivered} delivered, ${st.read} read, ${st.replied} replied, ${st.failed} failed`]);
    rows.push(...reasonRows(s.not_sent_reasons, "Not sent"), ...reasonRows(s.stopped_reasons, "Stopped"), ...reasonRows(s.delivery_reasons, "Delivery failed"));
    parts.push(block(s.name, s.active ? null : "Deleted", rows));
  }

  const rr = data.reasons.map((r) => [`${STAGES[r.stage] || r.stage}: ${r.reason}`, `${r.total} (batches ${r.batch}, sequences ${r.sequence}, not assigned ${r.other})`]);
  parts.push(block("Why messages did not go through", rr.length ? null : "None in this range.", rr));
  $("cr6-detail").replaceChildren(...parts);

  $("cr6-note").textContent =
    `${data.from} to ${data.to}. Batches are listed by their send time and show all their messages so far. Sequences show people enrolled in the range and messages sent in the range. ` +
    (data.tracking_since ? `Tracking by batch and sequence started ${data.tracking_since}; older sends are counted under Not assigned. ` : "Tracking by batch and sequence has not recorded anything yet. ") +
    `Replied means the contact wrote within 3 days of the message. Read counts only contacts who have read receipts on. Not sent counts contacts, delivery failures count messages. Counts only, no message text or numbers.`;
  $("cr6-csv").disabled = false;
}

async function load() {
  $("cr6-error").textContent = "";
  $("cr6-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/campaigns?days=${encodeURIComponent($("cr6-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("cr6-csv").disabled = true;
    $("cr6-tiles").replaceChildren();
    $("cr6-detail").replaceChildren();
    $("cr6-error").textContent = err && err.message ? err.message : String(err);
    $("cr6-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("cr6-csv").addEventListener("click", () => {
  if (!data) return;
  const msg = (m) => [m.total, m.sent, m.delivered, m.read, m.replied, m.failed];
  const head = ["Messages", "Accepted by Meta", "Delivered", "Read", "Replied", "Failed"];
  const rows = [["Where messages came from", ...head],
    ["All", ...msg(data.totals)], ["Scheduled batches", ...msg(data.origin.batch)], ["Sequences", ...msg(data.origin.sequence)], ["Not assigned", ...msg(data.origin.other)]];
  rows.push([], ["Batch", "Template", "Send time (Malawi)", "Contacts", "Waiting", "Failed", "Skipped", "Cancelled", "Tracked", ...head]);
  for (const b of data.batches) rows.push([short(b.batch_id), b.template, when(b.run_at), b.contacts, b.waiting, b.failed, b.skipped, b.cancelled, b.tracked ? "yes" : "no", ...msg(b.messages)]);
  rows.push([], ["Sequence", "Step", "Template", ...head]);
  for (const s of data.sequences) for (const st of s.steps) rows.push([s.name, st.position === null ? "" : st.position, st.template, ...msg(st)]);
  rows.push([], ["Sequence", "Enrolled in range", "Still going", "Completed", "Stopped: replied", "Stopped: other", "Failed"]);
  for (const s of data.sequences) rows.push([s.name, s.enrolled, s.going, s.completed, s.replied_stop, s.stopped_other, s.failed]);
  rows.push([], ["Reason", "Where it stopped", "Total", "Batches", "Sequences", "Not assigned"]);
  for (const r of data.reasons) rows.push([r.reason, STAGES[r.stage] || r.stage, r.total, r.batch, r.sequence, r.other]);
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-campaigns-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("cr6-range").addEventListener("change", load);
$("cr6-refresh").addEventListener("click", load);
load();
