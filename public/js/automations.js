import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const $ = (id) => document.getElementById(id);
const WHEN = { "customer.created": "a new customer is added", "message.received": "a message arrives", "handoff.requested": "a chat needs a person", "lead.captured": "a lead is captured", "order.created": "an order is placed", "order.status_changed": "an order status changes", "order.paid": "an order is paid" };
const DO = { add_tag: "add tag", remove_tag: "remove tag", set_field: "set field", assign: "assign the chat to", send_text: "send the message", send_template: "send the template", call_webhook: "call the webhook", start_flow: "start the flow" };
// K2: where a new customer or lead first came from. The values are the source types of lib/source.js (the first one means any).
const SRC = { "": "any source", whatsapp_ad: "an ad (click to WhatsApp)", website: "the website chat", telegram_link: "a Telegram link", direct: "writing by themselves" };
const SOURCE_EVENTS = ["customer.created", "lead.captured"];
let flowNames = {};
let names = {};
let hookNames = {};
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };

async function run(fn) {
  $("au-error").textContent = "";
  try { await fn(); } catch (err) { $("au-error").textContent = err.message; }
}
function button(text, fn) {
  const b = el("button", text, "small-btn secondary-btn");
  b.type = "button";
  b.onclick = () => run(async () => { await fn(); await load(); });
  return b;
}
async function load() {
  const { allowed, rules, runs, people, hooks, flows = [], can_call } = await apiFetch("/api/automations");
  flowNames = Object.fromEntries(flows.map((f) => [f.id, f.name]));
  $("au-flow").replaceChildren(...(flows.length ? flows.map((f) => new Option(f.enabled ? f.name : f.name + " (off)", f.id)) : [new Option("Make a flow on the Flows page first", "")]));
  names = Object.fromEntries(people.map((p) => [p.uid, p.name]));
  $("au-who").replaceChildren(...people.map((p) => new Option(p.name, p.uid)));
  hookNames = Object.fromEntries(hooks.map((h) => [h.id, h.name]));
  $("au-hook").replaceChildren(...(hooks.length ? hooks.map((h) => new Option(h.name, h.id)) : [new Option("Add a webhook address in Settings first", "")]));
  const opt = [...$("au-action").options].find((o) => o.value === "call_webhook");
  opt.hidden = opt.disabled = !can_call;
  const target = (r) => r.action === "assign" ? names[r.value] || "a removed person" : r.action === "call_webhook" ? hookNames[r.value] || "a removed address" : r.action === "start_flow" ? flowNames[r.value] || "a removed flow" : r.value;
  const did = (r) => `${DO[r.action]} ${target(r)}`;
  $("au-runs").replaceChildren(...(runs.length ? runs.map((r) => el("div", `${new Date(r.created_at).toLocaleString("en-GB")}: ${did(r)}, ${r.customer || "customer"}. ${r.result}.`, "au-card")) : [el("p", "No runs yet.", "set-hint")]));
  $("au-form").hidden = !allowed;
  $("au-plan").hidden = allowed;
  $("au-list").replaceChildren(...rules.map((r) => {
    const row = el("div", null, "au-card");
    const what = r.action === "set_field" ? `${DO[r.action]} ${r.field_key} = ${r.value}` : did(r);
    row.append(
      el("div", `When ${WHEN[r.event]}${SOURCE_EVENTS.includes(r.event) ? `${r.source_type ? ` from ${SRC[r.source_type] || r.source_type}` : ""}${r.match_text ? ` with a campaign containing "${r.match_text}"` : ""}` : r.match_text ? ` containing "${r.match_text}"` : ""}, ${what}. Ran ${r.runs} times.${r.enabled ? "" : " Off."}`),
      button(r.enabled ? "Turn off" : "Turn on", () => apiFetch(`/api/automations/${r.id}`, { method: "PATCH", body: { enabled: !r.enabled } })),
      button("Delete", async () => { if (confirm("Delete this rule?")) await apiFetch(`/api/automations/${r.id}`, { method: "DELETE" }); }),
    );
    return row;
  }));
}
function shape() {
  const src = SOURCE_EVENTS.includes($("au-event").value);
  $("au-source").hidden = !src;
  $("au-match").hidden = $("au-event").value !== "message.received" && !src;
  $("au-match").placeholder = src ? "Only if the ad id, ad headline, campaign or link code contains (optional)" : "Only if the message contains (optional)";
  $("au-flow").hidden = $("au-action").value !== "start_flow";
  $("au-key").hidden = $("au-action").value !== "set_field";
  $("au-who").hidden = $("au-action").value !== "assign";
  $("au-hook").hidden = $("au-action").value !== "call_webhook";
  $("au-value").hidden = !$("au-who").hidden || !$("au-hook").hidden || !$("au-flow").hidden;
  const a = $("au-action").value;
  $("au-key").hidden = a !== "set_field" && a !== "send_template";
  $("au-key").placeholder = a === "send_template" ? "Variables, separated by |" : "Field name";
  $("au-value").placeholder = a === "send_text" ? "Message. {{name}} adds their name" : a === "send_template" ? "Approved template name" : "Tag or value";
  $("au-value").maxLength = a === "send_text" ? 1000 : a === "send_template" ? 100 : 40;
  $("au-key").maxLength = a === "send_template" ? 300 : 40;
}
for (const [v, t] of Object.entries(WHEN)) $("au-event").add(new Option("When " + t, v));
for (const [v, t] of Object.entries(SRC)) $("au-source").add(new Option(v ? "Only if it came from " + t : "From any source", v));
for (const [v, t] of Object.entries(DO)) $("au-action").add(new Option(t, v));
$("au-event").onchange = $("au-action").onchange = shape;
shape();
$("au-add").onclick = () => run(async () => {
  await apiFetch("/api/automations", { method: "POST", body: { event: $("au-event").value, action: $("au-action").value, value: $("au-action").value === "assign" ? $("au-who").value : $("au-action").value === "call_webhook" ? $("au-hook").value : $("au-action").value === "start_flow" ? $("au-flow").value : $("au-value").value, field_key: $("au-key").value, match_text: $("au-match").value, source_type: SOURCE_EVENTS.includes($("au-event").value) ? $("au-source").value : "" } });
  $("au-value").value = $("au-key").value = $("au-match").value = "";
  await load();
});
onAuthStateChanged(getAuth(), (user) => {
  if (user) run(load);
  else location.href = "../login.html";
});
