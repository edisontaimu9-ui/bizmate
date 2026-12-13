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
    li.textContent = `${k.name}: ${k.prefix}... ${k.scopes.includes("write") ? "read and write" : "read only"}${k.sandbox ? ", TEST key" : ""}, ${k.last_used_at ? "last used " + day(k.last_used_at) : "never used"}. `;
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
    const lb = document.createElement("button");
    lb.type = "button";
    lb.className = "small-btn secondary-btn";
    lb.textContent = "Log";
    lb.addEventListener("click", () => run(async () => showLog(k, (await apiFetch(`${PATH}/${k.id}/log`)).log)));
    li.appendChild(lb);
    li.appendChild(document.createTextNode(" "));
    li.appendChild(b);
    list.appendChild(li);
  }
}

// I11a: the last 100 calls of one key. Method, path, status and time only, never the data.
function showLog(k, rows) {
  const box = $("dev-log");
  box.hidden = false;
  box.innerHTML = "";
  const h = document.createElement("p");
  h.className = "set-hint";
  h.textContent = rows.length ? `Last ${rows.length} calls of ${k.name} (newest first). Only calls with a valid key are listed.` : `No calls yet for ${k.name}.`;
  box.appendChild(h);
  const ul = document.createElement("ul");
  ul.className = "set-list";
  ul.style.paddingLeft = "18px";
  for (const r of rows) {
    const li = document.createElement("li");
    const t = new Date(r.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });
    li.textContent = `${t} ${r.method} ${r.path} ${r.status} ${r.ms} ms`;
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

async function run(fn) {
  const buttons = document.querySelectorAll("#dev-card button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (err) { $("dev-msg").textContent = err.message; }
  buttons.forEach((b) => (b.disabled = false));
}

$("dev-create").addEventListener("click", () => run(async () => {
  $("dev-msg").textContent = "";
  const d = await apiFetch(PATH, { method: "POST", body: { name: $("dev-name").value, scopes: $("dev-write").checked ? ["read", "write"] : ["read"], sandbox: $("dev-sandbox").checked } });
  $("dev-sandbox").checked = false;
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
