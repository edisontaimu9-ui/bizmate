import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../index.html";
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
    if (account.webhookUrl) webhookCard.scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    errorText.textContent = err.message;
    errorText.classList.add("visible");
  } finally {
    saveBtn.disabled = false;
  }
});

document.getElementById("disconnect-btn").addEventListener("click", async () => {
  if (!confirm("Disconnect WhatsApp? Your saved token and webhook will be deleted and the assistant will stop replying on WhatsApp.")) return;
  try {
    const account = await apiFetch("/api/whatsapp", { method: "DELETE" });
    form.reset();
    render(account);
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
