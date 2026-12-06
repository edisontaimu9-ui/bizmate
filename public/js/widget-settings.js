import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else load();
});

const $ = (id) => document.getElementById(id);
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]; // 1..7
let current = null;

const daysBox = $("days");
DAYS.forEach((name, i) => {
  const l = document.createElement("label");
  l.style.cssText = "display:flex;align-items:center;gap:4px;margin:0";
  const c = document.createElement("input");
  c.type = "checkbox";
  c.value = String(i + 1);
  c.style.width = "auto";
  l.append(c, document.createTextNode(name));
  daysBox.appendChild(l);
});

function showError(msg) {
  $("error-text").textContent = msg || "";
  $("ok-msg").textContent = "";
}
function showOk(msg) {
  $("ok-msg").textContent = msg || "";
  $("error-text").textContent = "";
}

function snippet(s) {
  return `<script src="${s.script_url}" data-key="${s.public_key}" async></script>`;
}

function fill(s) {
  current = s;
  $("enabled").checked = s.enabled;
  $("origins").value = (s.allowed_origins || []).join("\n");
  $("title").value = s.title;
  $("greeting").value = s.greeting;
  $("color").value = s.color;
  $("ask-contact").checked = s.ask_contact;
  $("offline").value = s.offline_message;
  $("tz").value = s.tz;
  const h = s.hours;
  $("use-hours").checked = Boolean(h);
  $("hours-box").style.display = h ? "block" : "none";
  if (h) {
    $("h-start").value = h.start;
    $("h-end").value = h.end;
  }
  for (const c of daysBox.querySelectorAll("input")) c.checked = h ? h.days.includes(Number(c.value)) : Number(c.value) <= 5;
  $("embed-card").style.display = s.exists && s.public_key ? "block" : "none";
  if (s.exists && s.public_key) {
    $("embed").value = snippet(s);
    $("preview").href = s.preview_url;
  }
  const noSites = !(s.allowed_origins || []).length;
  $("origins-hint").style.color = noSites ? "#d93025" : "";
}

async function load() {
  try {
    fill(await apiFetch("/api/widget-settings"));
  } catch (err) {
    showError(err.message);
  }
}

$("use-hours").addEventListener("change", () => {
  $("hours-box").style.display = $("use-hours").checked ? "block" : "none";
});

function collect() {
  const body = {
    enabled: $("enabled").checked,
    allowed_origins: $("origins").value.split("\n").map((x) => x.trim()).filter(Boolean),
    title: $("title").value.trim(),
    greeting: $("greeting").value.trim(),
    color: $("color").value,
    ask_contact: $("ask-contact").checked,
    offline_message: $("offline").value.trim(),
    tz: $("tz").value.trim() || "Africa/Blantyre",
  };
  body.hours = $("use-hours").checked
    ? { days: [...daysBox.querySelectorAll("input:checked")].map((c) => Number(c.value)), start: $("h-start").value, end: $("h-end").value }
    : null;
  return body;
}

$("save").addEventListener("click", async () => {
  const btn = $("save");
  btn.disabled = true;
  showError("");
  try {
    const body = collect();
    fill(await apiFetch("/api/widget-settings", { method: "PATCH", body }));
    showOk(body.enabled && !body.allowed_origins.length ? "Saved. Add your website address above, or the chat will not show on it." : "Saved.");
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
  }
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("embed").value);
    showOk("Code copied.");
  } catch {
    $("embed").select();
    showOk("Select the code and copy it.");
  }
});

$("rotate").addEventListener("click", async () => {
  if (!confirm("Make a new code? The code already on your website will stop working until you replace it.")) return;
  try {
    fill(await apiFetch("/api/widget-settings", { method: "PATCH", body: { rotate_key: true } }));
    showOk("New code ready. Replace the old one on your website.");
  } catch (err) {
    showError(err.message);
  }
});
