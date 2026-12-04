import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../index.html";
  else load();
});

const panel = document.getElementById("panel");
const denied = document.getElementById("denied");

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function render(d) {
  denied.style.display = "none";
  panel.style.display = "block";
  document.getElementById("cred-status").textContent =
    "Access token: " + (d.hasAccessToken ? "saved" : "not saved") + " · App secret: " + (d.hasAppSecret ? "saved" : "not saved");
  document.getElementById("env-note").style.display = d.usingEnvFallback ? "block" : "none";
  document.getElementById("a-url").textContent = d.webhookUrl;
  document.getElementById("a-verify").textContent = d.verifyToken || "Save credentials to create one";

  const list = document.getElementById("num-list");
  if (!d.numbers.length) {
    list.innerHTML = '<p style="font-size:14px;color:#6b7573;">No shared numbers yet.</p>';
    return;
  }
  list.innerHTML = d.numbers.map((n) =>
    '<div style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">' +
      '<div style="flex:1;min-width:0"><strong>' + esc(n.label || "Number") + "</strong>" +
      '<div class="item-meta">' + esc(n.phone_number_id) + (n.inUse ? " · in use" : "") + "</div></div>" +
      '<button type="button" class="secondary-btn" style="width:auto;flex:none;margin:0;padding:8px 14px" data-del="' + esc(n.phone_number_id) + '">Remove</button></div>'
  ).join("");
  list.querySelectorAll("[data-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      const inUse = b.parentElement.textContent.includes("in use");
      if (!confirm(inUse ? "A business is using this number. Removing it stops that business sending and receiving. Remove anyway?" : "Remove this number?")) return;
      try {
        render(await apiFetch("/api/admin/whatsapp/numbers/" + encodeURIComponent(b.dataset.del), { method: "DELETE" }));
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

async function load() {
  try {
    render(await apiFetch("/api/admin/whatsapp"));
  } catch (err) {
    panel.style.display = "none";
    denied.style.display = "block";
    if (!/Not allowed/.test(String(err.message))) {
      denied.querySelector("p").textContent = "Could not load: " + (err.message || err);
    }
  }
}

document.getElementById("cred-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("cred-error");
  const btn = document.getElementById("cred-btn");
  err.classList.remove("visible");
  btn.disabled = true;
  try {
    const t = document.getElementById("a-token");
    const s = document.getElementById("a-secret");
    render(await apiFetch("/api/admin/whatsapp", { method: "PATCH", body: { accessToken: t.value, appSecret: s.value } }));
    t.value = "";
    s.value = "";
  } catch (x) {
    err.textContent = x.message;
    err.classList.add("visible");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("num-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("num-error");
  const btn = document.getElementById("num-btn");
  err.classList.remove("visible");
  btn.disabled = true;
  try {
    const id = document.getElementById("n-id");
    const label = document.getElementById("n-label");
    render(await apiFetch("/api/admin/whatsapp/numbers", { method: "POST", body: { phoneNumberId: id.value, label: label.value } }));
    id.value = "";
    label.value = "";
  } catch (x) {
    err.textContent = x.message;
    err.classList.add("visible");
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const text = document.getElementById(btn.dataset.copy).textContent;
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Select and copy manually"; }
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });
});
