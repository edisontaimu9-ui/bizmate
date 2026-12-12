import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// I4: inbound hooks, owner only. A new address is shown once, then only its first characters.
const $ = (id) => document.getElementById(id);
const PATH = "/api/developer/hooks";
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" });

function show(d) {
  $("hk-sub").textContent = d.enabled
    ? "A hook is a private address. When a form, Zapier or your own system sends a message to it, BizMate messages that customer on WhatsApp. Treat the address like a password."
    : "Hooks are on the Growth and Business plans. Open Plan and billing to upgrade.";
  $("hk-form").hidden = !d.enabled;
  const cap = $("hk-cap");
  cap.textContent = d.enabled && d.daily_limit !== null && d.used_today !== null ? `Messages sent from outside systems today (API and hooks): ${d.used_today} of ${d.daily_limit}. Resets at midnight, Malawi time.` : "";
  const list = $("hk-list");
  list.innerHTML = "";
  for (const h of d.hooks) {
    const li = document.createElement("li");
    li.textContent = `${h.name}: ${h.prefix}... sent today ${h.sent_today}, last 30 days ${h.sent_30d}${h.refused_30d ? " (" + h.refused_30d + " refused)" : ""}${h.recorded_30d ? ", recorded " + h.recorded_30d : ""}, ${h.last_used_at ? "last used " + day(h.last_used_at) : "never used"}. `;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "small-btn secondary-btn";
    b.textContent = "Remove";
    let armed = false;
    b.addEventListener("click", () => run(async () => {
      if (!armed) { armed = true; b.textContent = "Tap again to remove"; return; }
      show(await apiFetch(`${PATH}/${h.id}`, { method: "DELETE" }));
      $("hk-new").hidden = true;
      $("hk-url").value = "";
      $("hk-msg").textContent = "Hook removed. Anything using it stops working now.";
    }));
    li.appendChild(b);
    list.appendChild(li);
  }
}

async function run(fn) {
  const buttons = document.querySelectorAll("#hk-card button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (err) { $("hk-msg").textContent = err.message; }
  buttons.forEach((b) => (b.disabled = false));
}

$("hk-create").addEventListener("click", () => run(async () => {
  $("hk-msg").textContent = "";
  const d = await apiFetch(PATH, { method: "POST", body: { name: $("hk-name").value } });
  $("hk-url").value = d.created.url;
  $("hk-new").hidden = false;
  $("hk-name").value = "";
  show(d);
}));
$("hk-copy").addEventListener("click", async () => {
  const el = $("hk-url");
  el.select();
  try { await navigator.clipboard.writeText(el.value); $("hk-msg").textContent = "Copied."; } catch { $("hk-msg").textContent = "Press and hold the address to copy it."; }
});
$("hk-done").addEventListener("click", () => {
  $("hk-new").hidden = true;
  $("hk-url").value = "";
});

// Fails for staff (403): the card stays hidden for them by data-owner-only.
apiFetch(PATH).then(show).catch((err) => { $("hk-sub").textContent = err.message; });
