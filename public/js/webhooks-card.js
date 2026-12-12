import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// I3b: outgoing webhooks card, owner only. The secret is shown once, when an address is added.
const $ = (id) => document.getElementById(id);
const PATH = "/api/developer/webhooks";
const when = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });
let events = [];
const open = { log: null, events: null }; // endpoint id whose log or event panel is open

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function btn(label, onClick, secondary = true) {
  const b = el("button", label, "small-btn" + (secondary ? " secondary-btn" : ""));
  b.type = "button";
  b.style.marginRight = "6px";
  b.style.marginTop = "6px";
  b.addEventListener("click", onClick);
  return b;
}
function checks(selected, prefix) {
  const wrap = el("div");
  for (const ev of events) {
    const label = el("label");
    label.style.cssText = "display:flex;gap:8px;align-items:center;margin-top:4px;font-size:13px";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = ev;
    cb.checked = selected.includes(ev);
    cb.dataset.group = prefix;
    label.appendChild(cb);
    label.appendChild(document.createTextNode(ev));
    wrap.appendChild(label);
  }
  return wrap;
}
const picked = (root) => Array.from(root.querySelectorAll("input[type=checkbox]:checked")).map((c) => c.value);

async function run(fn) {
  const buttons = document.querySelectorAll("#wh-card button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (err) { $("wh-msg").textContent = err.message; }
  buttons.forEach((b) => (b.disabled = false));
}

async function renderLog(li, ep) {
  const box = el("ul");
  box.style.cssText = "padding-left:18px;font-size:12px;margin:6px 0 0";
  const d = await apiFetch(`${PATH}/${ep.id}/deliveries`);
  if (!d.deliveries.length) box.appendChild(el("li", "Nothing sent yet. Press Send test."));
  for (const x of d.deliveries) {
    const tail = x.last_error ? ` (${x.last_error})` : "";
    box.appendChild(el("li", `${when(x.created_at)} ${x.event_type}: ${x.status}, ${x.attempts} ${x.attempts === 1 ? "try" : "tries"}, answer ${x.last_status ?? "none"}${tail}`));
  }
  li.appendChild(box);
}

function show(d) {
  events = d.events;
  $("wh-sub").textContent = d.enabled
    ? "BizMate calls your server when something happens (new order, new customer, handoff). Each call is signed. Deliveries leave within about 5 minutes."
    : "Webhooks are on the Growth and Business plans. Open Plan and billing to upgrade.";
  $("wh-form").hidden = !d.enabled;
  if (!$("wh-events").firstChild) $("wh-events").appendChild(checks(events, "new"));
  const list = $("wh-list");
  list.innerHTML = "";
  for (const ep of d.endpoints) {
    const li = el("li");
    li.style.marginBottom = "12px";
    li.appendChild(el("strong", ep.description || "Webhook"));
    li.appendChild(el("div", ep.url, "set-hint"));
    li.lastChild.style.wordBreak = "break-all";
    const state = ep.enabled ? "On" : "Off" + (ep.disabled_reason ? `: ${ep.disabled_reason}` : "");
    li.appendChild(el("div", `${state}. ${ep.events.length} of ${events.length} events.${ep.failures ? ` ${ep.failures} failed in a row.` : ""}`, "set-hint"));
    li.appendChild(btn("Send test", () => run(async () => {
      const r = await apiFetch(`${PATH}/${ep.id}/test`, { method: "POST", body: {} });
      $("wh-msg").textContent = r.ok ? `Test delivered (answer ${r.status}).` : `Test failed: ${r.error || "answer " + r.status}`;
      if (open.log === ep.id) show(await apiFetch(PATH));
    })));
    li.appendChild(btn(open.log === ep.id ? "Hide log" : "Log", () => run(async () => {
      open.log = open.log === ep.id ? null : ep.id;
      show(await apiFetch(PATH));
    })));
    li.appendChild(btn("Events", () => run(async () => {
      open.events = open.events === ep.id ? null : ep.id;
      show(await apiFetch(PATH));
    })));
    li.appendChild(btn(ep.enabled ? "Switch off" : "Switch on", () => run(async () => {
      show(await apiFetch(`${PATH}/${ep.id}`, { method: "PATCH", body: { enabled: !ep.enabled } }));
      $("wh-msg").textContent = ep.enabled ? "Switched off." : "Switched on.";
    })));
    let armed = false;
    const rm = btn("Remove", () => run(async () => {
      if (!armed) { armed = true; rm.textContent = "Tap again to remove"; return; }
      if (open.log === ep.id) open.log = null;
      if (open.events === ep.id) open.events = null;
      show(await apiFetch(`${PATH}/${ep.id}`, { method: "DELETE" }));
      $("wh-msg").textContent = "Removed with its log.";
    }));
    li.appendChild(rm);
    if (open.events === ep.id) {
      const panel = el("div");
      panel.appendChild(checks(ep.events, ep.id));
      panel.appendChild(btn("Save events", () => run(async () => {
        const chosen = picked(panel);
        if (!chosen.length) { $("wh-msg").textContent = "Choose at least one event."; return; }
        open.events = null;
        show(await apiFetch(`${PATH}/${ep.id}`, { method: "PATCH", body: { events: chosen } }));
        $("wh-msg").textContent = "Events saved.";
      }), false));
      li.appendChild(panel);
    }
    list.appendChild(li);
    if (open.log === ep.id) renderLog(li, ep).catch((err) => { $("wh-msg").textContent = err.message; });
  }
}

$("wh-create").addEventListener("click", () => run(async () => {
  $("wh-msg").textContent = "";
  const chosen = picked($("wh-events"));
  if (!chosen.length) { $("wh-msg").textContent = "Choose at least one event."; return; }
  const d = await apiFetch(PATH, { method: "POST", body: { url: $("wh-url").value.trim(), description: $("wh-desc").value, events: chosen } });
  $("wh-secret").value = d.created.secret;
  $("wh-new").hidden = false;
  $("wh-url").value = "";
  $("wh-desc").value = "";
  show(d);
}));
$("wh-copy").addEventListener("click", async () => {
  const input = $("wh-secret");
  input.select();
  try { await navigator.clipboard.writeText(input.value); $("wh-msg").textContent = "Copied."; } catch { $("wh-msg").textContent = "Press and hold the secret to copy it."; }
});
$("wh-done").addEventListener("click", () => {
  $("wh-secret").value = "";
  $("wh-new").hidden = true;
});

// Fails for staff (403): the card stays hidden for them by data-owner-only.
apiFetch(PATH).then(show).catch((err) => { $("wh-sub").textContent = err.message; });
