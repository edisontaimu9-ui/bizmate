import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// I6: read-only integrations overview (owner and manager). Each card links to the page that
// already manages it. All text goes in with textContent.

const $ = (id) => document.getElementById(id);
const LABEL = { connected: "On", off: "Off", attention: "Needs attention", locked: "Plan", unknown: "Unknown" };

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function card(c) {
  const row = el("div", null, "ig-card");
  const main = el("div", null, "ig-main");
  main.appendChild(el("b", c.title));
  main.appendChild(el("div", c.summary, "ig-sum"));
  if (c.last_at && when(c.last_at)) main.appendChild(el("div", `${c.last_label || "Last activity"}: ${when(c.last_at)}`, "ig-when"));
  const side = el("div", null, "ig-side");
  side.appendChild(el("span", LABEL[c.state] || "Unknown", `ig-tag ${c.state}`));
  const a = el("a", c.state === "locked" ? "See plans" : c.link, "small-btn secondary-btn");
  a.href = c.state === "locked" ? "billing.html" : c.href;
  side.appendChild(a);
  row.appendChild(main);
  row.appendChild(side);
  return row;
}

async function load() {
  $("ig-error").textContent = "";
  try {
    const d = await apiFetch("/api/integrations");
    const box = $("ig-list");
    box.textContent = "";
    let group = "";
    for (const c of d.cards) {
      if (c.group !== group) {
        group = c.group;
        box.appendChild(el("div", group, "ig-group"));
      }
      box.appendChild(card(c));
    }
  } catch (err) {
    $("ig-list").textContent = "";
    $("ig-error").textContent = err.message;
  }
}

$("ig-refresh").addEventListener("click", load);
onAuthStateChanged(getAuth(), (user) => {
  if (user) load();
  else location.href = "../login.html";
});
