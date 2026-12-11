import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadStatus();
});

const statusLine = document.getElementById("status-line");
const statusDetail = document.getElementById("status-detail");
const form = document.getElementById("whatsapp-form");
const saveBtn = document.getElementById("save-btn");
const errorText = document.getElementById("error-text");
const webhookCard = document.getElementById("webhook-card");
const testCard = document.getElementById("test-card");
const tokenInput = document.getElementById("access-token");
const secretInput = document.getElementById("app-secret");

function render(account) {
  statusDetail.textContent = "";
  webhookCard.style.display = "none";
  testCard.style.display = "none";

  if (account.status !== "connected") {
    statusLine.innerHTML = `<span class="status-badge human">not connected</span>`;
    return;
  }

  const number = account.displayPhoneNumber ? ` (${escapeHtml(account.displayPhoneNumber)})` : "";
  const bad = account.mode === "own" && account.tokenValid === false;
  statusLine.innerHTML = bad
    ? `<span class="status-badge human">token problem</span> — Phone Number ID: ${escapeHtml(account.phone_number_id)}`
    : `<span class="status-badge assistant">connected</span> — Phone Number ID: ${escapeHtml(account.phone_number_id)}${number}`;
  if (bad) {
    statusDetail.textContent = `Meta rejected your saved token (${account.tokenError || "unknown error"}). Paste a new permanent token below and save.`;
  }

  document.getElementById("phone-number-id").value = account.phone_number_id || "";
  document.getElementById("waba-id").value = account.waba_id || "";
  tokenInput.placeholder = account.hasAccessToken ? "Saved. Leave blank to keep" : "Paste your token";
  secretInput.placeholder = account.hasAppSecret ? "Saved. Leave blank to keep" : "Paste your app secret";
  testCard.style.display = "block";

  if (account.webhookUrl) {
    document.getElementById("webhook-url").textContent = account.webhookUrl;
    document.getElementById("verify-token").textContent = account.verifyToken || "";
    webhookCard.style.display = "block";
  }
}

async function loadStatus() {
  try {
    render(await apiFetch("/api/whatsapp"));
  } catch (err) {
    console.error(err); statusLine.title = String(err.message || err);
    statusLine.textContent = /No business found/.test(String(err.message)) ? "Create your business first on the My Business page." : "Could not load connection status: " + (err.message || err);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorText.classList.remove("visible");
  saveBtn.disabled = true;

  try {
    const account = await apiFetch("/api/whatsapp", {
      method: "PATCH",
      body: {
        phoneNumberId: document.getElementById("phone-number-id").value,
        wabaId: document.getElementById("waba-id").value,
        accessToken: tokenInput.value,
        appSecret: secretInput.value,
      },
    });
    tokenInput.value = "";
    secretInput.value = "";
    render(account);
    window.dispatchEvent(new Event("bizmate:whatsapp-changed"));
    if (account.webhookUrl) webhookCard.scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    errorText.textContent = err.message;
    errorText.classList.add("visible");
  } finally {
    saveBtn.disabled = false;
  }
});

document.getElementById("disconnect-btn").addEventListener("click", async () => {
  if (!confirm("Disconnect WhatsApp? This disconnects ALL your numbers. Your saved tokens and webhooks will be deleted and the assistant will stop replying on WhatsApp. To remove only an extra number, use Remove in Your numbers.")) return;
  try {
    const account = await apiFetch("/api/whatsapp", { method: "DELETE" });
    form.reset();
    render(account);
    window.dispatchEvent(new Event("bizmate:whatsapp-changed"));
  } catch (err) {
    errorText.textContent = err.message;
    errorText.classList.add("visible");
  }
});

document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const text = document.getElementById(btn.dataset.copy).textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = "Copied";
    } catch {
      btn.textContent = "Select and copy manually";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });
});

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// WhatsApp catalogue: settings, sync, CSV download, profile visibility.
const catId = document.getElementById("cat-id");
const catSite = document.getElementById("cat-site");
const catBrand = document.getElementById("cat-brand");
const catResult = document.getElementById("cat-result");
const catError = document.getElementById("cat-error");
const catVisibleBtn = document.getElementById("cat-visible");
let catVisible = false;

function catFail(msg) {
  catError.textContent = msg;
  catError.classList.add("visible");
}
function catSkipText(skipped) {
  if (!skipped || !skipped.length) return "";
  const show = skipped.slice(0, 8).map((s) => `${s.name || "(no name)"} (${s.reason})`).join(", ");
  return ` Skipped: ${show}${skipped.length > 8 ? ", …" : ""}.`;
}
function paintVisible() {
  catVisibleBtn.textContent = catVisible ? "Hide catalogue from my profile" : "Show catalogue on my profile";
}
async function withBusy(btn, label, fn) {
  catError.classList.remove("visible");
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    await fn();
  } catch (err) {
    catFail(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
    if (btn === catVisibleBtn) paintVisible();
  }
}

(async () => {
  try {
    const s = await apiFetch("/api/catalog-settings");
    catId.value = s.catalog_id || "";
    catSite.value = s.website_url || "";
    catBrand.value = s.brand || "";
    catVisible = !!s.visible;
    paintVisible();
    if (s.last_synced_at) catResult.textContent = `Last sync: ${new Date(s.last_synced_at).toLocaleString()}. ${s.last_sync_summary || ""}`;
    document.getElementById("cat-auto").checked = !!s.auto_sync;
    document.getElementById("cat-auto-status").textContent = s.auto_sync_error ? `Automatic update problem: ${s.auto_sync_error} Trying again soon.` : "";
  } catch (err) {
    catFail(err.message);
  }
})();

// F10: automatic catalogue updates. The server refuses it on a shared number or without a catalogue ID and website.
document.getElementById("cat-auto").addEventListener("change", async (e) => {
  const box = e.target;
  try {
    await saveCatalogSettings();
    await apiFetch("/api/catalog-settings", { method: "PATCH", body: { auto_sync: box.checked } });
    catResult.textContent = box.checked ? "Automatic updates are on." : "Automatic updates are off.";
  } catch (err) {
    box.checked = !box.checked;
    catFail(err.message);
  }
});

const catSaveBtn = document.getElementById("cat-save");
async function saveCatalogSettings() {
  await apiFetch("/api/catalog-settings", {
    method: "PATCH",
    body: { catalog_id: catId.value, website_url: catSite.value, brand: catBrand.value },
  });
}
catSaveBtn.addEventListener("click", () =>
  withBusy(catSaveBtn, "Saving…", async () => {
    await saveCatalogSettings();
    catResult.textContent = "Saved.";
  })
);
const catSyncBtn = document.getElementById("cat-sync");
catSyncBtn.addEventListener("click", () =>
  withBusy(catSyncBtn, "Syncing…", async () => {
    await saveCatalogSettings();
    const r = await apiFetch("/api/catalog/sync", { method: "POST", body: {} });
    catResult.textContent = `${r.summary}${catSkipText(r.skipped)}${r.problems.length ? " Meta rejected: " + r.problems.join(" | ") : ""} Meta may take a few minutes to show the items.`;
  })
);
const catCsvBtn = document.getElementById("cat-csv");
catCsvBtn.addEventListener("click", () =>
  withBusy(catCsvBtn, "Preparing…", async () => {
    await saveCatalogSettings();
    const r = await apiFetch("/api/catalog/export", { method: "POST", body: {} });
    const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "bizmate-meta-catalog.csv";
    a.click();
    URL.revokeObjectURL(url);
    catResult.textContent = `Downloaded ${r.count} products.${catSkipText(r.skipped)} Upload it in Commerce Manager under Data sources.`;
  })
);
catVisibleBtn.addEventListener("click", () =>
  withBusy(catVisibleBtn, "Working…", async () => {
    const r = await apiFetch("/api/catalog/visibility", { method: "POST", body: { visible: !catVisible } });
    catVisible = r.visible;
    catResult.textContent = catVisible ? "The catalogue icon should now appear on your profile." : "The catalogue is hidden from your profile.";
  })
);
