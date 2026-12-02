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
const cancelBtn = $("tc-cancel");
const LOCKED = ["tc-name", "tc-category", "tc-lang"];
let editId = null;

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

// Live preview: a WhatsApp style bubble built from the form. Variables show the
// example text when one is typed, otherwise the {{n}} marker. Text only.
function renderPreview() {
  const box = $("tc-preview");
  if (!box) return;
  const ex = [...exEl.querySelectorAll("input")].map((x) => x.value.trim());
  const fill = (s) => String(s || "").replace(/\{\{(\d+)\}\}/g, (m, n) => ex[Number(n) - 1] || m);
  const header = $("tc-header").value.trim();
  const body = bodyEl.value;
  const footer = $("tc-footer").value.trim();
  const btns = [];
  for (const id of ["tc-qr1", "tc-qr2", "tc-qr3"]) if ($(id).value.trim()) btns.push($(id).value.trim());
  if ($("tc-url-text").value.trim()) btns.push("\u2197 " + $("tc-url-text").value.trim());
  if ($("tc-phone-text").value.trim()) btns.push("\u260E " + $("tc-phone-text").value.trim());
  box.textContent = "";
  const add = (parent, cls, text) => {
    const d = document.createElement("div");
    d.className = cls;
    d.textContent = text;
    parent.appendChild(d);
    return d;
  };
  if (!header && !body.trim() && !footer && btns.length === 0) {
    add(box, "pv-count", "The preview appears here as you type.");
    return;
  }
  const bubble = add(box, "pv-bubble", "");
  if (header) add(bubble, "pv-h", header);
  if (body.trim()) add(bubble, "pv-b", fill(body));
  if (footer) add(bubble, "pv-f", footer);
  for (const b of btns) add(bubble, "pv-btn", b);
  add(box, "pv-count", `Body ${body.length}/1024 | Header ${header.length}/60 | Footer ${footer.length}/60`);
}
$("create-card").addEventListener("input", renderPreview);
renderPreview();

$("tc-name").addEventListener("blur", () => {
  const el = $("tc-name");
  if (el.disabled) return;
  el.value = el.value.trim().toLowerCase().replace(/[\s-]+/g, "_");
});

function setValues(v) {
  $("tc-header").value = v.header || "";
  bodyEl.value = v.body || "";
  $("tc-footer").value = v.footer || "";
  const q = v.quickReplies || [];
  ["tc-qr1", "tc-qr2", "tc-qr3"].forEach((id, i) => ($(id).value = q[i] || ""));
  $("tc-url-text").value = (v.url && v.url.text) || "";
  $("tc-url").value = (v.url && v.url.url) || "";
  $("tc-url-ex").value = (v.url && v.url.example) || "";
  $("tc-phone-text").value = (v.phone && v.phone.text) || "";
  $("tc-phone").value = (v.phone && v.phone.number) || "";
  exEl.textContent = "";
  syncExamples();
  const ex = v.examples || [];
  [...exEl.querySelectorAll("input")].forEach((inp, i) => (inp.value = ex[i] || ""));
  renderPreview();
}

function endEdit() {
  editId = null;
  $("tc-title").textContent = "Create a template";
  btn.textContent = "Send to Meta for review";
  cancelBtn.style.display = "none";
  for (const id of LOCKED) $(id).disabled = false;
  $("tc-name").value = "";
  setValues({});
}

// The Templates page asks for an edit by firing this event with the shaped template.
window.addEventListener("tpl-edit", (e) => {
  const t = e.detail;
  if (!t || !t.editable || !t.edit || !t.id) return;
  editId = t.id;
  errEl.textContent = "";
  $("tc-title").textContent = `Edit ${t.name}`;
  $("tc-name").value = t.name;
  $("tc-category").value = t.category;
  const lang = $("tc-lang");
  if (![...lang.options].some((o) => o.value === t.language)) {
    const o = document.createElement("option");
    o.value = t.language;
    o.textContent = t.language;
    lang.appendChild(o);
  }
  lang.value = t.language;
  for (const id of LOCKED) $(id).disabled = !(id === "tc-category" && t.status !== "APPROVED");
  setValues(t.edit);
  btn.textContent = "Save changes to Meta";
  cancelBtn.style.display = "";
  const why = t.rejectedReason ? `Meta rejected it (${t.rejectedReason}). Fix the text, or change the category if that was the reason, then save to resubmit. ` : "";
  const catNote = t.status === "APPROVED" ? "Name, language and category cannot change." : "Name and language cannot change.";
  statusEl.textContent = why + "Saving replaces the whole template at Meta and it is reviewed again. " + catNote;
  $("create-card").scrollIntoView({ behavior: "smooth", block: "start" });
});

cancelBtn.addEventListener("click", () => {
  errEl.textContent = "";
  statusEl.textContent = "";
  endEdit();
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
    if (editId) {
      const r = await apiFetch("/api/templates/edit", { method: "POST", body: { ...payload, id: editId } });
      endEdit();
      statusEl.textContent = `Saved ${r.name}. Meta reviews it again, so refresh the list in a minute to see its status.`;
    } else {
      const r = await apiFetch("/api/templates/create", { method: "POST", body: payload });
      statusEl.textContent = `Sent to Meta as ${r.name} (${r.status}, ${r.category}). Approval can take minutes to a day. Refresh the list below to see it.`;
    }
    const refresh = $("refresh-btn");
    if (refresh) refresh.click();
  } catch (err) {
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    btn.disabled = false;
  }
});
