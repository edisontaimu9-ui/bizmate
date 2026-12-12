import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// G5: the Payments card on Settings, owner only. Money goes to the owner's own PayChangu wallet.
const $ = (id) => document.getElementById(id);
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" });
const BACK = { connected: "PayChangu connected.", cancelled: "Connection cancelled.", failed: "PayChangu was not connected. Try again." };
const PATH = "/api/payments/paychangu";
const TEST_KEY = "bizmate-test-tx"; // G6a: the last test payment on this phone
const lastTest = () => { try { return localStorage.getItem(TEST_KEY) || ""; } catch { return ""; } };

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
  $("pay-test").hidden = !(ok && d.test_mode);
  $("pay-verify").hidden = !(ok && d.test_mode && lastTest());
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
$("pay-test").addEventListener("click", () => run(async () => {
  const d = await apiFetch(`${PATH}/test`, { method: "POST" });
  try { localStorage.setItem(TEST_KEY, d.tx_ref); } catch {}
  location.href = d.url;
}));
$("pay-verify").addEventListener("click", () => run(async () => {
  $("pay-msg").textContent = (await apiFetch(`${PATH}/test/verify`, { method: "POST", body: { tx_ref: lastTest() } })).message;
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

// PayChangu may add its own query after ours, so only the start is compared.
if ((new URLSearchParams(location.search).get("paytest") || "").startsWith("back")) $("pay-msg").textContent = "Back from PayChangu. Tap Check test payment.";
const back = new URLSearchParams(location.search).get("paychangu");
if (BACK[back]) $("pay-msg").textContent = BACK[back];
// Fails for staff (403): the card stays hidden for them by data-owner-only.
apiFetch(PATH).then(show).catch((err) => { $("pay-sub").textContent = err.message; });
