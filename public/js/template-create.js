import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const $ = (id) => document.getElementById(id);
const bodyEl = $("tc-body");
const exEl = $("tc-examples");
const errEl = $("tc-error");
const statusEl = $("tc-status");
const btn = $("tc-btn");

// One example box per variable found in the body, keeping what was typed.
function syncExamples() {
  const nums = new Set();
  for (const m of bodyEl.value.matchAll(/\{\{(\d+)\}\}/g)) nums.add(Number(m[1]));
  const n = nums.size ? Math.max(...nums) : 0;
  const old = [...exEl.querySelectorAll("input")].map((x) => x.value);
  exEl.textContent = "";
  for (let k = 1; k <= Math.min(n, 10); k++) {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.placeholder = `Example for {{${k}}}`;
    inp.value = old[k - 1] || "";
    inp.maxLength = 100;
    exEl.appendChild(inp);
  }
}
bodyEl.addEventListener("input", syncExamples);

$("tc-name").addEventListener("blur", () => {
  const el = $("tc-name");
  el.value = el.value.trim().toLowerCase().replace(/[\s-]+/g, "_");
});

btn.addEventListener("click", async () => {
  errEl.textContent = "";
  statusEl.textContent = "";
  const url = $("tc-url").value.trim();
  const payload = {
    name: $("tc-name").value.trim(),
    category: $("tc-category").value,
    language: $("tc-lang").value,
    header: $("tc-header").value,
    body: bodyEl.value,
    examples: [...exEl.querySelectorAll("input")].map((x) => x.value),
    footer: $("tc-footer").value,
    quickReplies: ["tc-qr1", "tc-qr2", "tc-qr3"].map((id) => $(id).value),
    url: url || $("tc-url-text").value.trim() ? { text: $("tc-url-text").value, url, example: $("tc-url-ex").value } : null,
    phone: $("tc-phone").value.trim() || $("tc-phone-text").value.trim() ? { text: $("tc-phone-text").value, number: $("tc-phone").value } : null,
  };
  btn.disabled = true;
  try {
    const r = await apiFetch("/api/templates/create", { method: "POST", body: payload });
    statusEl.textContent = `Sent to Meta as ${r.name} (${r.status}, ${r.category}). Approval can take minutes to a day. Refresh the list below to see it.`;
    const refresh = $("refresh-btn");
    if (refresh) refresh.click();
  } catch (err) {
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    btn.disabled = false;
  }
});
