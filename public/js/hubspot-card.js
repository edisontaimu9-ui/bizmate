import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// I10d: HubSpot connection, owner only. The token is write-only.
const $ = (id) => document.getElementById(id);
const when = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });

function show(d) {
  $("hs-form").hidden = d.connected;
  $("hs-on").hidden = !d.connected;
  if (!d.connected) {
    $("hs-sub").textContent = "Send each BizMate customer to HubSpot as a contact, and add a note when an order is paid. One way: BizMate to HubSpot. Names and phones already in HubSpot are never overwritten.";
    return;
  }
  $("hs-sub").textContent = "Connected. New customers and paid orders are sent to HubSpot within about 5 minutes.";
  const bits = [d.last_sync_at ? "Last sync " + when(d.last_sync_at) : "Nothing synced yet", d.pending ? d.pending + " waiting" : "Nothing waiting"];
  if (d.last_error) bits.push("Last problem: " + d.last_error);
  $("hs-state").textContent = bits.join(". ") + ".";
}

async function run(fn) {
  const buttons = document.querySelectorAll("#hs-card button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (err) { $("hs-msg").textContent = err.message; }
  buttons.forEach((b) => (b.disabled = false));
}

$("hs-connect").addEventListener("click", () => run(async () => {
  $("hs-msg").textContent = "";
  show(await apiFetch("/api/hubspot/connect", { method: "POST", body: { token: $("hs-token").value } }));
  $("hs-token").value = "";
  $("hs-msg").textContent = "Connected.";
}));
let armed = false;
$("hs-off").addEventListener("click", () => run(async () => {
  if (!armed) { armed = true; $("hs-off").textContent = "Tap again to disconnect"; return; }
  armed = false;
  $("hs-off").textContent = "Disconnect";
  show(await apiFetch("/api/hubspot", { method: "DELETE" }));
  $("hs-msg").textContent = "Disconnected. Contacts already in HubSpot stay there.";
}));

// Fails for staff (403): the card stays hidden for them by data-owner-only.
apiFetch("/api/hubspot").then(show).catch((err) => { $("hs-sub").textContent = err.message; });
