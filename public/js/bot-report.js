import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J3: chatbot and AI card on the Team page (owner and manager). Text goes in with textContent.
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

function render() {
  const c = data.chats;
  $("br-tiles").replaceChildren(
    tile(c.answered, "Chats answered automatically"),
    tile(c.alonePct === null ? "n/a" : `${c.alone} (${c.alonePct}%)`, "Ended without a person"),
    tile(data.handoffsAfterAi, "Handoffs after AI"),
    tile(data.newGaps, "New unanswered questions"),
    tile(data.openGaps, "Open now"),
    tile(data.ai.limit === null ? data.ai.used : `${data.ai.used} / ${data.ai.limit}`, "AI replies this month")
  );
  const g = el("div", undefined, "ar-grid");
  for (const k of data.kinds) g.append(el("span", k.label), el("span", String(k.count)));
  $("br-kinds").replaceChildren(data.kinds.length ? g : el("div", "No automatic replies in this range.", "tm-sub"));
  $("br-note").textContent = `${data.from} to ${data.to}. "Without a person" means closed or quiet for 24 hours with no staff involved. It does not prove the customer was helped. Reply counts start from the J1 update.`;
  $("br-csv").disabled = false;
}

async function load() {
  $("br-error").textContent = "";
  $("br-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/bot?days=${encodeURIComponent($("br-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("br-csv").disabled = true;
    $("br-tiles").replaceChildren();
    $("br-kinds").replaceChildren();
    $("br-error").textContent = err && err.message ? err.message : String(err);
    $("br-error").classList.add("visible");
  }
}

// Only dates, numbers and our own fixed labels, so no cell can start a spreadsheet formula.
$("br-csv").addEventListener("click", () => {
  if (!data) return;
  const rows = [["Day", "AI answers", "AI could not answer", "Other automatic messages", "New unanswered questions"]];
  for (const d of data.days) rows.push([d.day, d.ai, d.fallback, d.other, d.gaps]);
  rows.push([], ["Reply type", "Count"], ...data.kinds.map((k) => [`"${k.label}"`, k.count]));
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-chatbot-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("br-range").addEventListener("change", load);
$("br-refresh").addEventListener("click", load);
load();
