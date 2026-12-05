// D1c-2: "Your numbers" card on the WhatsApp page (owner only). Lists every connected
// number, adds another one, makes a number the default and removes an extra one.
// The server enforces all rules; this page only shows what it returns. All text comes from
// the server or from the owner and is inserted with textContent.
import { apiFetch } from "./api.js";

const card = document.getElementById("numbers-card");
const list = document.getElementById("numbers-list");
const note = document.getElementById("numbers-note");
const errorText = document.getElementById("numbers-error");
const addBtn = document.getElementById("numbers-add-btn");
const form = document.getElementById("numbers-form");
const saveBtn = document.getElementById("numbers-save");
const cancelBtn = document.getElementById("numbers-cancel");

const LABEL = { green: "Healthy", yellow: "Needs a look", red: "Needs action" };
const TONE = { green: "g", yellow: "y", red: "r" };
let openDetailsFor = null;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function fail(message) {
  errorText.textContent = message;
  errorText.classList.add("visible");
}

function clearError() {
  errorText.textContent = "";
  errorText.classList.remove("visible");
}

async function act(btn, label, fn) {
  clearError();
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    render(await fn());
  } catch (err) {
    fail(err.message);
    btn.disabled = false;
    btn.textContent = old;
  }
}

function copyRow(title, value) {
  const wrap = el("div", "wn-copy");
  wrap.appendChild(el("div", "item-meta", title));
  const code = el("code", "", value);
  wrap.appendChild(code);
  const btn = el("button", "secondary-btn", "Copy");
  btn.type = "button";
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.textContent = "Copied";
    } catch {
      btn.textContent = "Select and copy manually";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });
  wrap.appendChild(btn);
  return wrap;
}

function numberRow(n, data) {
  const row = el("div", "wn-row");
  const top = el("div", "wn-top");
  const name = el("div", "wn-name", n.label || n.display_phone_number || n.phone_number_id);
  top.appendChild(name);
  if (n.is_default) top.appendChild(el("span", "status-badge assistant", "Default"));
  const lv = LABEL[n.level];
  if (lv) top.appendChild(el("span", "wn-pill " + TONE[n.level], lv));
  row.appendChild(top);
  row.appendChild(el("div", "item-meta", "Phone Number ID: " + n.phone_number_id));

  if (n.mode === "own" && n.webhookUrl && !n.is_default) {
    const det = el("details", "wn-details");
    if (openDetailsFor === n.phone_number_id) det.open = true;
    det.appendChild(el("summary", "", "Webhook details"));
    det.appendChild(
      el("p", "item-meta", "Same Meta app as your first number? You do not need these, messages already arrive on your first webhook. A different Meta app? Paste both into that app's WhatsApp webhook settings and subscribe to messages.")
    );
    det.appendChild(copyRow("Callback URL", n.webhookUrl));
    det.appendChild(copyRow("Verify token", n.verifyToken || ""));
    row.appendChild(det);
  }

  if (n.id && !n.is_default) {
    const acts = el("div", "wn-actions");
    const def = el("button", "secondary-btn", "Set as default");
    def.type = "button";
    def.addEventListener("click", () => {
      if (!confirm("Make this number your default? Templates, scheduled sends and sequences will leave from it.")) return;
      act(def, "Working…", () => apiFetch(`/api/whatsapp/numbers/${n.id}/default`, { method: "POST", body: {} }));
    });
    const rm = el("button", "secondary-btn", "Remove");
    rm.type = "button";
    rm.addEventListener("click", () => {
      if (!confirm("Remove this number from BizMate? Chats that came in on it will be answered from your default number. You can also remove it in Meta.")) return;
      act(rm, "Removing…", () => apiFetch(`/api/whatsapp/numbers/${n.id}`, { method: "DELETE" }));
    });
    acts.appendChild(def);
    acts.appendChild(rm);
    row.appendChild(acts);
  }
  return row;
}

function render(data) {
  list.textContent = "";
  const nums = (data && data.numbers) || [];
  if (!nums.length) {
    card.style.display = "none";
    return;
  }
  card.style.display = "block";
  nums.forEach((n) => list.appendChild(numberRow(n, data)));
  const full = nums.length >= (data.max || 5);
  addBtn.disabled = full;
  addBtn.textContent = full ? `Limit of ${data.max} numbers reached` : "Add another number";
  note.textContent =
    nums.length > 1
      ? "A reply to a customer leaves from the number they last wrote to. Templates, scheduled sends and sequences leave from your default number."
      : "Add a second number if you use more than one. A reply to a customer leaves from the number they last wrote to.";
  form.style.display = "none";
  addBtn.style.display = "";
  openDetailsFor = null;
}

addBtn.addEventListener("click", () => {
  clearError();
  form.style.display = "block";
  addBtn.style.display = "none";
  document.getElementById("numbers-phone-id").focus();
});

cancelBtn.addEventListener("click", () => {
  clearError();
  form.reset();
  form.style.display = "none";
  addBtn.style.display = "";
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearError();
  saveBtn.disabled = true;
  const phone = document.getElementById("numbers-phone-id").value.trim();
  try {
    openDetailsFor = phone;
    const data = await apiFetch("/api/whatsapp/numbers", {
      method: "POST",
      body: {
        phoneNumberId: phone,
        label: document.getElementById("numbers-label").value,
        wabaId: document.getElementById("numbers-waba").value,
        accessToken: document.getElementById("numbers-token").value,
        appSecret: document.getElementById("numbers-secret").value,
      },
    });
    form.reset();
    render(data); // draws the new number with its webhook details open, then clears the flag
  } catch (err) {
    openDetailsFor = null;
    fail(err.message);
  } finally {
    saveBtn.disabled = false;
  }
});

async function load() {
  try {
    render(await apiFetch("/api/whatsapp/numbers"));
  } catch (err) {
    console.error(err);
    card.style.display = "none";
  }
}

// The connection card above saves or disconnects: reload this list.
window.addEventListener("bizmate:whatsapp-changed", load);
load();
