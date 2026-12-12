import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// I1: API keys, owner only. A new key is shown once, then only its first characters.
const $ = (id) => document.getElementById(id);
const PATH = "/api/developer/keys";
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" });

function show(d) {
  $("dev-sub").textContent = d.enabled
    ? "Keys let other apps (Zapier, Make, your own code) read or change your BizMate data through the API. Treat them like passwords."
    : "The developer API is on the Growth and Business plans. Open Plan and billing to upgrade.";
  $("dev-form").hidden = !d.enabled;
  const list = $("dev-list");
  list.innerHTML = "";
  for (const k of d.keys) {
    const li = document.createElement("li");
    li.textContent = `${k.name}: ${k.prefix}... ${k.scopes.includes("write") ? "read and write" : "read only"}, ${k.last_used_at ? "last used " + day(k.last_used_at) : "never used"}. `;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "small-btn secondary-btn";
    b.textContent = "Revoke";
    let armed = false;
    b.addEventListener("click", () => run(async () => {
      if (!armed) { armed = true; b.textContent = "Tap again to revoke"; return; }
      show(await apiFetch(`${PATH}/${k.id}`, { method: "DELETE" }));
      $("dev-new").hidden = true;
      $("dev-key").value = "";
      $("dev-msg").textContent = "Key revoked. Anything using it stops working now.";
    }));
    li.appendChild(b);
    list.appendChild(li);
  }
}

async function run(fn) {
  const buttons = document.querySelectorAll("#dev-card button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (err) { $("dev-msg").textContent = err.message; }
  buttons.forEach((b) => (b.disabled = false));
}

$("dev-create").addEventListener("click", () => run(async () => {
  $("dev-msg").textContent = "";
  const d = await apiFetch(PATH, { method: "POST", body: { name: $("dev-name").value, scopes: $("dev-write").checked ? ["read", "write"] : ["read"] } });
  $("dev-key").value = d.created.key;
  $("dev-new").hidden = false;
  $("dev-name").value = "";
  show(d);
}));
$("dev-copy").addEventListener("click", async () => {
  const el = $("dev-key");
  el.select();
  try { await navigator.clipboard.writeText(el.value); $("dev-msg").textContent = "Copied."; } catch { $("dev-msg").textContent = "Press and hold the key to copy it."; }
});

// Fails for staff (403): the card stays hidden for them by data-owner-only.
apiFetch(PATH).then(show).catch((err) => { $("dev-sub").textContent = err.message; });
