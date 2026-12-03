import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// Engagement report: who you messaged and how they responded, per contact, per
// saved segment and per tag, with CSV export. Numbers use the same definitions
// as Analytics. "Replied" is exact when the contact tapped a button or swiped to
// reply to your message, otherwise a 3 day time-window match.

const SHOW_MAX = 50;
const TZ = "Africa/Blantyre";

const $ = (id) => document.getElementById(id);
const rangeEl = $("rp-range");
const refreshBtn = $("rp-refresh");
const errEl = $("rp-error");
const sumEl = $("rp-summary");
const tilesEl = $("rp-tiles");
const segEl = $("rp-segments");
const tagEl = $("rp-tags");
const filterEl = $("rp-filter");
const searchEl = $("rp-search");
const listEl = $("rp-list");
const listNoteEl = $("rp-list-note");
const csvContactsBtn = $("rp-csv-contacts");
const csvSendsBtn = $("rp-csv-sends");
const csvNoteEl = $("rp-csv-note");

let data = null;

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function pct(r) {
  return r === null || r === undefined ? "n/a" : `${r}%`;
}

const fmtDate = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });
function when(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : fmtDate.format(d);
}

// replied > read > delivered > failed only > nothing confirmed yet.
export function engagementOf(c) {
  if (c.replied > 0) return "replied";
  if (c.read > 0) return "read";
  if (c.delivered > 0) return "delivered";
  if (c.failed > 0 && c.sent === 0) return "failed";
  return "no confirmation yet";
}

function tile(label, value, sub, bad) {
  return `<div class="an-tile${bad ? " an-bad" : ""}"><div class="an-num">${escapeHtml(value)}</div><div class="an-lbl">${escapeHtml(label)}</div><div class="an-sub">${escapeHtml(sub)}</div></div>`;
}

function renderTiles(t) {
  tilesEl.innerHTML =
    tile("Contacts messaged", t.contacts, `${t.sends} message(s)`, false) +
    tile("Replied", t.contactsReplied, `${pct(t.responseRate)} of contacts`, false) +
    tile("Read", t.contactsRead, `${pct(t.contacts ? Math.round((t.contactsRead / t.contacts) * 1000) / 10 : null)} of contacts`, false) +
    tile("Delivered", t.delivered, `${pct(t.deliveredRate)} of sent`, false) +
    (t.failed > 0 ? tile("Failed", t.failed, "see the sends export", true) : "");
}

function groupLine(g) {
  return `${g.contacts} messaged | replied ${g.contactsReplied} (${pct(g.responseRate)}) | read ${g.read} | delivered ${g.delivered} | failed ${g.failed}`;
}

function renderGroups() {
  const segs = data.segments || [];
  segEl.innerHTML = segs.length
    ? segs
        .map(
          (s) =>
            `<div class="res-row"><strong>${escapeHtml(s.name)}</strong> <span class="tpl-meta">(${s.members} opted-in member(s))</span><div class="tpl-meta">${escapeHtml(groupLine(s))}</div></div>`
        )
        .join("")
    : '<div class="page-subtitle">No saved segments yet. Create them on the Contacts page.</div>';
  const tags = data.tags || [];
  tagEl.innerHTML = tags.length
    ? tags
        .map((t) => `<div class="res-row"><strong>${escapeHtml(t.tag)}</strong><div class="tpl-meta">${escapeHtml(groupLine(t))}</div></div>`)
        .join("")
    : '<div class="page-subtitle">None of the contacts messaged in this range have tags.</div>';
}

function shownContacts() {
  const f = filterEl.value;
  const q = searchEl.value.trim().toLowerCase();
  return (data.contacts || []).filter((c) => {
    if (f && engagementOf(c) !== f) return false;
    if (!q) return true;
    return ((c.name || "") + " " + c.number + " " + c.tags.join(" ")).toLowerCase().includes(q);
  });
}

function renderList() {
  const rows = shownContacts();
  listNoteEl.textContent = `${rows.length} of ${data.contacts.length} contact(s)${rows.length > SHOW_MAX ? `, showing the first ${SHOW_MAX}. The CSV has all of them.` : "."}`;
  listEl.innerHTML = rows
    .slice(0, SHOW_MAX)
    .map((c) => {
      const e = engagementOf(c);
      const bits = [`sent ${c.sent}`, `delivered ${c.delivered}`, `read ${c.read}`, `replied ${c.replied}`];
      if (c.failed) bits.push(`failed ${c.failed}`);
      const last = c.lastRepliedAt ? `last reply ${when(c.lastRepliedAt)}` : c.lastReadAt ? `last read ${when(c.lastReadAt)}` : `last sent ${when(c.lastSentAt)}`;
      return `<div class="res-row"><strong>${escapeHtml(c.name || "(no name)")}</strong> | ${escapeHtml(c.number)} <span class="chip">${escapeHtml(e)}</span>
        <div class="tpl-meta">${escapeHtml(bits.join(" | "))} | ${escapeHtml(last)}${c.tags.length ? " | " + escapeHtml(c.tags.join(", ")) : ""}</div></div>`;
    })
    .join("");
}

async function load() {
  errEl.textContent = "";
  sumEl.textContent = "Loading...";
  refreshBtn.disabled = true;
  try {
    data = await apiFetch(`/api/reports/engagement?days=${encodeURIComponent(rangeEl.value)}`);
    const t = data.totals;
    sumEl.textContent = t.contacts
      ? `${t.contacts} contact(s) messaged in the last ${data.days} days. ${t.contactsReplied} replied (${pct(t.responseRate)}).${data.truncated ? " List cut at 5000 contacts." : ""}`
      : `Nothing was sent in the last ${data.days} days.`;
    renderTiles(t);
    renderGroups();
    renderList();
    csvContactsBtn.disabled = !t.contacts;
  } catch (err) {
    data = null;
    sumEl.textContent = "";
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    refreshBtn.disabled = false;
  }
}

// ---- CSV ----

// A cell starting with = + - @ would run as a formula when opened in Excel or
// Sheets (contact names are typed by other people), so it gets a leading '.
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  return [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

function download(name, text) {
  // BOM so Excel reads accents and non-Latin names correctly.
  const blob = new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function stamp() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());
}

csvContactsBtn.addEventListener("click", () => {
  if (!data) return;
  const rows = shownContacts().map((c) => [
    c.name || "", c.number, c.tags.join("; "), c.optIn, engagementOf(c),
    c.total, c.sent, c.delivered, c.read, c.replied, c.failed,
    when(c.lastSentAt), when(c.lastReadAt), when(c.lastRepliedAt),
  ]);
  const text = toCsv(
    ["Name", "Number", "Tags", "Consent", "Engagement", "Messages", "Sent", "Delivered", "Read", "Replied", "Failed", "Last sent", "Last read", "Last reply"],
    rows
  );
  download(`bizmate-contacts-${data.days}d-${stamp()}.csv`, text);
  csvNoteEl.textContent = `Saved ${rows.length} contact(s). The filter and search above are applied. Times are Malawi time.`;
});

csvSendsBtn.addEventListener("click", async () => {
  csvNoteEl.textContent = "Preparing...";
  csvSendsBtn.disabled = true;
  try {
    const r = await apiFetch(`/api/reports/sends?days=${encodeURIComponent(rangeEl.value)}`);
    const rows = (r.sends || []).map((s) => [
      s.template, s.name || "", s.number || "", s.status || "", s.deliveryStatus || "", s.error || "",
      when(s.createdAt), when(s.sentAt), when(s.deliveredAt), when(s.readAt), when(s.repliedAt),
      s.billable === null ? "" : s.billable ? "yes" : "no", s.pricing || "",
    ]);
    download(
      `bizmate-sends-${r.days}d-${stamp()}.csv`,
      toCsv(["Message", "Name", "Number", "Status", "Delivery", "Error", "Created", "Sent", "Delivered", "Read", "Replied", "Billable", "Pricing"], rows)
    );
    csvNoteEl.textContent = `Saved ${rows.length} send(s)${r.truncated ? " (cut at 10000, pick a shorter range for the rest)" : ""}. Times are Malawi time.`;
  } catch (err) {
    csvNoteEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    csvSendsBtn.disabled = false;
  }
});

rangeEl.addEventListener("change", load);
refreshBtn.addEventListener("click", load);
filterEl.addEventListener("change", () => data && renderList());
searchEl.addEventListener("input", () => data && renderList());
load();
