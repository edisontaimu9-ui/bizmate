import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";
import { makeZip } from "./zip.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// I5d: all the business data as one ZIP of CSV files, owner only. The server builds the files.
const button = document.getElementById("data-download");
const status = document.getElementById("data-status");
button.addEventListener("click", async () => {
  button.disabled = true;
  status.textContent = "Preparing...";
  try {
    const d = await apiFetch("/api/business-export");
    const url = URL.createObjectURL(makeZip(d.files.map((f) => ({ name: f.name, text: "\uFEFF" + f.csv }))));
    const a = document.createElement("a");
    a.href = url;
    a.download = d.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    const cut = d.files.filter((f) => f.truncated).map((f) => f.name);
    status.textContent = `Downloaded ${d.files.length} files.${cut.length ? ` Not every row is in: ${cut.join(", ")}.` : ""}`;
  } catch (err) {
    status.textContent = err.message;
  }
  button.disabled = false;
});
