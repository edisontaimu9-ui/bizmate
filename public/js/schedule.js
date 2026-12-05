import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const atEl = document.getElementById("sched-at");
const btn = document.getElementById("sched-btn");
const errEl = document.getElementById("sched-error");
const statusEl = document.getElementById("sched-status");
const summaryEl = document.getElementById("scheduled-summary");
const listEl = document.getElementById("scheduled-list");
const listErrEl = document.getElementById("scheduled-error");
const refreshBtn = document.getElementById("scheduled-refresh");

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmt(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString();
}

async function loadScheduled() {
  listErrEl.textContent = "";
  refreshBtn.disabled = true;
  try {
    const data = await apiFetch("/api/templates/scheduled");
    const batches = Array.isArray(data.batches) ? data.batches : [];
    summaryEl.textContent = batches.length
      ? "Sends run every 5 minutes, at most 5 contacts per run, so large batches take a while."
      : "Nothing scheduled.";
    listEl.innerHTML = "";
    for (const b of batches) {
      const parts = [];
      for (const k of ["scheduled", "sending", "sent", "failed", "skipped", "cancelled"]) if (b[k]) parts.push(`${k} ${b[k]}`);
      const div = document.createElement("div");
      div.className = "res-row";
      div.innerHTML =
        `<strong>${escapeHtml(b.templateName)}</strong> | ${escapeHtml(fmt(b.runAt))} | ${b.total} contact(s)<br>` +
        `<span class="tpl-meta">${escapeHtml(parts.join(", "))}</span>` +
        (b.note ? `<div class="tpl-reason">${escapeHtml(b.note)}</div>` : "");
      if (b.scheduled > 0) {
        const c = document.createElement("button");
        c.type = "button";
        c.textContent = `Cancel ${b.scheduled} waiting`;
        c.addEventListener("click", () => cancelBatch(b.batchId, b.scheduled));
        div.appendChild(c);
      }
      listEl.appendChild(div);
    }
  } catch (err) {
    summaryEl.textContent = "";
    listErrEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    refreshBtn.disabled = false;
  }
}

async function cancelBatch(batchId, n) {
  if (!window.confirm(`Cancel ${n} waiting message(s)? Messages already picked up cannot be recalled.`)) return;
  listErrEl.textContent = "";
  try {
    const r = await apiFetch("/api/templates/scheduled/cancel", { method: "POST", body: { batchId } });
    statusEl.textContent = `Cancelled ${r.cancelled}.`;
  } catch (err) {
    listErrEl.textContent = err && err.message ? err.message : String(err);
  }
  loadScheduled();
}

btn.addEventListener("click", async () => {
  errEl.textContent = "";
  statusEl.textContent = "";
  const st = window.bizmateSendState;
  if (!st) {
    errEl.textContent = "The send panel is still loading. Try again in a moment.";
    return;
  }
  const t = st.template;
  if (!t) {
    errEl.textContent = "Choose a template first.";
    return;
  }
  const vars = st.readVars();
  for (let i = 0; i < vars.length; i++) {
    if (vars[i].mode !== "name" && !vars[i].value) {
      errEl.textContent = `Fill in the value for {{${i + 1}}}.`;
      return;
    }
  }
  const hm = st.readHeaderMedia ? st.readHeaderMedia() : null;
  if (t.mediaHeader && (!hm || !/^https:\/\//i.test(hm.url))) {
    errEl.textContent = `Add a header ${t.mediaHeader.toLowerCase()}: an https link or an uploaded file.`;
    return;
  }
  const ids = [...st.selected];
  if (ids.length === 0) {
    errEl.textContent = "Select at least one contact.";
    return;
  }
  if (!atEl.value) {
    errEl.textContent = "Pick a date and time.";
    return;
  }
  const when = new Date(atEl.value);
  if (isNaN(when.getTime()) || when.getTime() < Date.now() + 2 * 60 * 1000) {
    errEl.textContent = "Pick a time at least 2 minutes from now.";
    return;
  }
  if (!window.confirm(`Schedule "${t.name}" for ${ids.length} contact(s) at ${when.toLocaleString()}?\n\nMeta bills each message sent. You can cancel waiting messages below.`)) return;

  btn.disabled = true;
  try {
    const r = await apiFetch("/api/templates/schedule", {
      method: "POST",
      body: { templateName: t.name, language: t.language, contactIds: ids, variables: vars, runAt: when.toISOString(), headerMedia: hm, numberId: (window.bizmateNumber && window.bizmateNumber.get()) || "" },
    });
    const eta = r.estimatedMinutes > 1 ? ` They go out about ${r.perMinute} a minute after the start time, so it takes about ${r.estimatedMinutes >= 120 ? Math.round(r.estimatedMinutes / 60) + " hours" : r.estimatedMinutes + " minutes"}. You can close the app.` : "";
    statusEl.textContent = `Scheduled ${r.scheduled} message(s). Skipped (not opted in): ${r.skipped}.${eta}`;
    loadScheduled();
  } catch (err) {
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    btn.disabled = false;
  }
});

refreshBtn.addEventListener("click", loadScheduled);
loadScheduled();
