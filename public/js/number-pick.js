import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

// D5: the "Send from" picker on the Templates page. Shown only when the business has two or
// more connected numbers. The other template scripts read the choice when they call the API:
//   window.bizmateNumber.get()  -> "" for the default number, else a whatsapp_numbers id
// and the page is told about a change with the "tpl-number-change" event.
if (getApps().length === 0) initializeApp(firebaseConfig);

let current = "";
window.bizmateNumber = { get: () => current };

const card = document.getElementById("number-pick-card");
const sel = document.getElementById("number-pick");

async function init() {
  if (!card || !sel) return;
  let list = [];
  try {
    const r = await apiFetch("/api/conversations/numbers");
    list = Array.isArray(r) ? r : [];
  } catch (err) {
    console.error(err);
  }
  if (list.length < 2) return; // one number or a failed read: no picker, everything uses the default
  sel.innerHTML = "";
  for (const n of list) {
    const o = document.createElement("option");
    o.value = n.is_default ? "" : n.id; // the default is sent as empty, same as before D5
    o.textContent = n.is_default ? `${n.label} (default)` : n.label;
    sel.appendChild(o);
  }
  card.style.display = "";
}

if (sel) {
  sel.addEventListener("change", () => {
    current = sel.value;
    window.dispatchEvent(new CustomEvent("tpl-number-change", { detail: { numberId: current } }));
  });
}
init();
