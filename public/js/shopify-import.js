import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

// F12: Shopify import card on the Products page. products.js (loaded first)
// starts Firebase; this file only waits for the signed in user.
const card = document.getElementById("shopify-card");
const connectBox = document.getElementById("shopify-connect");
const connectedBox = document.getElementById("shopify-connected");
const info = document.getElementById("shopify-info");
const progress = document.getElementById("shopify-progress");
const errorEl = document.getElementById("shopify-error");
const importBtn = document.getElementById("shopify-import-btn");
const connectBtn = document.getElementById("shopify-connect-btn");

let resumeCursor = null; // kept in memory so Continue picks up after a slow down
let totals = null;

function fail(msg) {
  errorEl.textContent = msg;
  errorEl.classList.add("visible");
}
function clearError() {
  errorEl.classList.remove("visible");
}

function show(status) {
  card.style.display = "block";
  if (!status.connected) {
    connectBox.style.display = "";
    connectedBox.style.display = "none";
    return;
  }
  connectBox.style.display = "none";
  connectedBox.style.display = "";
  const when = status.last_import_at ? new Date(status.last_import_at).toLocaleString() : "never";
  info.textContent = `Connected to ${status.shop_name || status.shop_domain} (${status.shop_domain}). Last full import: ${when}.`;
}

async function init() {
  try {
    show(await apiFetch("/api/shopify"));
  } catch {
    card.style.display = "none"; // not set up yet, or no access: the page looks as before
  }
}

connectBtn.addEventListener("click", async () => {
  clearError();
  connectBtn.disabled = true;
  try {
    const status = await apiFetch("/api/shopify/connect", {
      method: "POST",
      body: { shop_domain: document.getElementById("shopify-domain").value, token: document.getElementById("shopify-token").value },
    });
    document.getElementById("shopify-token").value = "";
    show(status);
  } catch (err) {
    fail(err.message);
  } finally {
    connectBtn.disabled = false;
  }
});

document.getElementById("shopify-disconnect-btn").addEventListener("click", async () => {
  if (!confirm("Disconnect Shopify? Products already imported stay in your list.")) return;
  clearError();
  try {
    show(await apiFetch("/api/shopify", { method: "DELETE" }));
    progress.textContent = "";
  } catch (err) {
    fail(err.message);
  }
});

importBtn.addEventListener("click", async () => {
  clearError();
  importBtn.disabled = true;
  if (!resumeCursor) totals = { created: 0, updated: 0, unchanged: 0, truncated: 0, products: 0 };
  try {
    for (;;) {
      const r = await apiFetch("/api/shopify/import", { method: "POST", body: resumeCursor ? { cursor: resumeCursor } : {} });
      for (const k of Object.keys(totals)) totals[k] += Number(r[k] || 0);
      progress.textContent = `Read ${totals.products} products so far: ${totals.created} new, ${totals.updated} changed, ${totals.unchanged} unchanged.`;
      if (r.done) {
        resumeCursor = null;
        let msg = `Done. ${totals.created} new, ${totals.updated} with a new price or photo, ${totals.unchanged} unchanged. Stock of products you already had was left alone.`;
        if (totals.truncated) msg += ` ${totals.truncated} product(s) have more than 20 variants, so only the first 20 were imported.`;
        progress.textContent = msg;
        if (totals.created || totals.updated) setTimeout(() => window.location.reload(), 2500);
        break;
      }
      resumeCursor = r.next_cursor;
    }
  } catch (err) {
    fail(err.message);
    if (resumeCursor) importBtn.textContent = "Continue";
  } finally {
    importBtn.disabled = false;
    if (!resumeCursor) importBtn.textContent = "Import now";
  }
});

onAuthStateChanged(getAuth(), (user) => {
  if (user) init();
});
