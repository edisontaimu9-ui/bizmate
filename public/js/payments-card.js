import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// G5: the Payments card on Settings, owner only. Money goes to the owner's own PayChangu wallet.
const $ = (id) => document.getElementById(id);
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" });
const BACK = { connected: "PayChangu connected.", cancelled: "Connection cancelled.", failed: "PayChangu was not connected. Try again." };
const PATH = "/api/payments/paychangu";
function show(d) {
  const a = d.account;
  const ok = a && a.status === "connected";
  const test = d.test_mode ? " Test mode." : "";
  $("pay-sub").textContent = !a
    ? (d.available ? "Not connected. Customer money goes to your own PayChangu wallet, BizMate never holds it." + test : "Coming soon.")
    : ok ? `Connected since ${day(a.connected_at)}.${test}` : "The connection stopped working. Connect again.";
  $("pay-connect").hidden = !d.available || ok;
  $("pay-connect").textContent = a ? "Reconnect" : "Connect";
  $("pay-check").hidden = !a;
  $("pay-off").hidden = !a;
  // G6c: owner switch. Off hides "Pay online now" at checkout and the staff Send payment link button.
  $("pay-switch").hidden = !ok;
  $("pay-switch").textContent = d.online_enabled === false ? "Online payment: off (tap to turn on)" : "Online payment: on (tap to turn off)";
  $("pay-switch").dataset.on = d.online_enabled === false ? "0" : "1";
}

async function run(fn) {
  const buttons = document.querySelectorAll("#pay-card button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (err) { $("pay-msg").textContent = err.message; }
  buttons.forEach((b) => (b.disabled = false));
}

$("pay-connect").addEventListener("click", () => run(async () => {
  location.href = (await apiFetch(`${PATH}/connect`, { method: "POST" })).url;
}));
$("pay-check").addEventListener("click", () => run(async () => {
  const d = await apiFetch(`${PATH}/check`, { method: "POST" });
  show(d);
  $("pay-msg").textContent = d.result === "ok" ? "The connection works." : d.result === "refused" ? "PayChangu refused it." : "Could not check right now.";
}));
$("pay-switch").addEventListener("click", () => run(async () => {
  const on = $("pay-switch").dataset.on !== "1";
  show(await apiFetch(PATH, { method: "PATCH", body: { enabled: on } }));
  $("pay-msg").textContent = on ? "Online payment is on." : "Online payment is off. Customers no longer see Pay online now.";
}));
let armed = false;
$("pay-off").addEventListener("click", () => run(async () => {
  if (!armed) {
    armed = true;
    $("pay-off").textContent = "Tap again to disconnect";
    return;
  }
  armed = false;
  $("pay-off").textContent = "Disconnect";
  show(await apiFetch(PATH, { method: "DELETE" }));
  $("pay-msg").textContent = "Disconnected. Also tap Revoke Access in PayChangu: Settings, Developer, Connect, Connected Apps.";
}));

const back = new URLSearchParams(location.search).get("paychangu");
if (BACK[back]) $("pay-msg").textContent = BACK[back];
// Fails for staff (403): the card stays hidden for them by data-owner-only.
apiFetch(PATH).then(show).catch((err) => { $("pay-sub").textContent = err.message; });
