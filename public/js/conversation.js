import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { statusLabel } from "./human-phase.js?v=2";
import { uploadFile } from "./upload.js?v=2";
import { sourceText } from "./source.js";
import { initProfilePanel } from "./profile-panel.js?v=3";
import { fillSavedReply } from "./saved-reply-fill.js";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else loadConversation();
});

const conversationId = new URLSearchParams(window.location.search).get("id");

const nameEl = document.getElementById("customer-name");
const badgeEl = document.getElementById("status-badge");
const controlsEl = document.getElementById("controls");
const messagesEl = document.getElementById("messages");
const replyForm = document.getElementById("reply-form");
const replyInput = document.getElementById("reply-input");
const replyHint = document.getElementById("reply-hint");
const errorText = document.getElementById("error-text");

if (!conversationId) {
  nameEl.textContent = "Conversation not found";
}

async function loadConversation() {
  if (!conversationId) return;
  try {
    const conv = await apiFetch(`/api/conversations/${conversationId}`);
    render(conv);
    startPresence();
  } catch (err) {
    showError(err.message);
  }
}

let you = { uid: "", role: "" };
let teamMembers = null; // owner and manager only, loaded once

function render(conv) {
  you = conv.you || you;
  const name = conv.customer?.name || conv.customer?.whatsapp_number || ({ web: "Web visitor", telegram: "Telegram contact" }[conv.channel] ? { web: "Web visitor", telegram: "Telegram contact" }[conv.channel] + " " + String(conv.external_id || "").slice(-4) : "Unknown customer");
  nameEl.textContent = name;
  badgeEl.textContent = statusLabel(conv);
  badgeEl.className = `status-badge ${conv.status}`;
  renderConsent(conv.customer);
  renderCollected(conv.customer);
  renderSource(conv);
  initProfilePanel({ customerId: conv.customer_id, conversationId, role: you.role, anchor: document.getElementById("assign-row") }); // E5

  renderControls(conv.status, conv);
  renderAssignment(conv);
  renderMessages(conv.messages || []);

  // Reply form only makes sense once the owner has actually taken over —
  // sending owner messages while the assistant is still active would be
  // confusing (customer would get two different "voices").
  replyForm.style.display = conv.status === "human" ? "flex" : "none";
  document.getElementById("assist-row").style.display = conv.status === "human" ? "flex" : "none";
  document.getElementById("saved-row").style.display = conv.status === "human" ? "flex" : "none";
  currentCustomer = conv.customer || null;
  currentChannel = conv.channel || "whatsapp";
  loadNotes();
  loadReminders();
  if (conv.status === "human") loadSavedReplies();
  replyHint.textContent =
    conv.status === "assistant"
      ? "The assistant is currently handling this conversation. Take over to reply yourself."
      : conv.status === "closed"
      ? "This conversation is closed."
      : conv.status === "human" && conv.keep_human
      ? "Kept with a person: the assistant will not step in or take this chat back by itself."
      : "";
}

function renderControls(status, conv = {}) {
  controlsEl.innerHTML = "";

  if (status === "assistant") {
    controlsEl.appendChild(makeButton("Take over conversation", "secondary-btn", () => setStatus("human")));
  }
  if (status === "human") {
    controlsEl.appendChild(makeButton("Return to assistant", "secondary-btn", () => setStatus("assistant")));
    controlsEl.appendChild(makeButton(conv.keep_human ? "Let the assistant return" : "Keep with human", "secondary-btn", () => setKeepHuman(!conv.keep_human)));
  }
  if (status !== "closed") {
    controlsEl.appendChild(makeButton("Close conversation", "danger-btn", () => setStatus("closed")));
  } else {
    controlsEl.appendChild(makeButton("Reopen (to assistant)", "secondary-btn", () => setStatus("assistant")));
  }
}

// Who has this chat. Owner and manager pick anyone (or nobody) from a list.
// An agent can claim a free chat or release their own.
function renderAssignment(conv) {
  const row = document.getElementById("assign-row");
  const label = document.getElementById("assign-label");
  const select = document.getElementById("assign-select");
  const btn = document.getElementById("assign-btn");
  row.style.display = "flex";
  const mine = conv.assigned_to && conv.assigned_to === you.uid;
  const auto = conv.assigned_by === "auto" ? " (automatically)" : "";
  label.textContent = !conv.assigned_to
    ? conv.awaiting_route && conv.status === "human"
      ? "Unassigned, waiting for an available agent"
      : "Unassigned"
    : mine
    ? "Assigned to you" + auto
    : `Assigned to ${conv.assigned_name || "a team member"}` + auto;
  select.style.display = "none";
  btn.style.display = "none";
  btn.onclick = null;
  select.onchange = null;
  if (conv.status === "closed") return; // a closed chat keeps its owner as history

  if (you.role === "agent") {
    if (!conv.assigned_to) {
      btn.textContent = "Claim this chat";
      btn.style.display = "";
      btn.onclick = () => assignTo(you.uid, btn);
    } else if (mine) {
      btn.textContent = "Release";
      btn.style.display = "";
      btn.onclick = () => assignTo(null, btn);
    }
    return;
  }

  // owner, manager
  select.style.display = "";
  fillPeople(select, conv.assigned_to || "");
  select.onchange = () => assignTo(select.value || null, select);
}

async function fillPeople(select, current) {
  if (!teamMembers) {
    try {
      const t = await apiFetch("/api/team");
      teamMembers = t.members || [];
    } catch (err) {
      console.error(err);
      teamMembers = [];
    }
  }
  select.innerHTML = '<option value="">Unassigned</option>';
  for (const m of teamMembers) {
    const o = document.createElement("option");
    o.value = m.uid;
    const n = (m.display_name || "").trim() || String(m.email || "").split("@")[0] || "Team member";
    o.textContent = m.uid === you.uid ? `${n} (you)` : n;
    select.appendChild(o);
  }
  select.value = current;
  // A person who has since left the team is not in the list: show the chat as unassigned.
  if (select.value !== current) select.value = "";
}

async function assignTo(uid, control) {
  hideError();
  control.disabled = true;
  try {
    await apiFetch(`/api/conversations/${conversationId}/assignment`, { method: "PATCH", body: { assigned_to: uid } });
  } catch (err) {
    showError(err.message);
  } finally {
    control.disabled = false;
  }
  loadConversation(); // always reload: shows the real state, also after a lost race
}

function makeButton(label, cls, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `small-btn ${cls}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

async function setKeepHuman(keep) {
  hideError();
  try {
    await apiFetch(`/api/conversations/${conversationId}/keep-human`, { method: "PATCH", body: { keep } });
    loadConversation();
  } catch (err) {
    showError(err.message);
  }
}

async function setStatus(status) {
  hideError();
  try {
    await apiFetch(`/api/conversations/${conversationId}`, { method: "PATCH", body: { status } });
    loadConversation();
  } catch (err) {
    showError(err.message);
  }
}

function renderMessages(messages) {
  messagesEl.innerHTML = "";
  for (const m of messages) {
    const row = document.createElement("div");
    const senderClass = m.sender === "customer" ? "customer" : m.sender === "owner" ? "owner" : "assistant";
    row.className = `msg ${senderClass}`;
    // Staff replies say who sent them. Replies from before C6, and ones sent from the owner's own phone, have no sender and read "Owner".
    const label =
      m.sender === "customer"
        ? "Customer"
        : m.sender === "owner"
        ? m.sent_by && m.sent_by === you.uid
          ? "You"
          : m.sent_by_name || "Owner"
        : "Assistant";
    let media = "";
    const safeUrl = typeof m.media_url === "string" && m.media_url.startsWith("https://") ? escapeHtml(m.media_url) : "";
    if (safeUrl && m.media_type === "image") {
      media = `<a href="${safeUrl}" target="_blank" rel="noopener"><img src="${safeUrl}" alt="Image" loading="lazy" style="display:block;max-width:100%;max-height:320px;border-radius:8px;margin-top:6px"></a>`;
    } else if (safeUrl && m.media_type === "audio") {
      media = `<audio controls preload="none" src="${safeUrl}" style="display:block;max-width:100%;margin-top:6px"></audio>`;
    } else if (safeUrl && m.media_type === "video") {
      media = `<video controls preload="none" playsinline src="${safeUrl}" style="display:block;max-width:100%;max-height:320px;border-radius:8px;margin-top:6px"></video>`;
    } else if (safeUrl && m.media_type === "document") {
      const name = escapeHtml(m.media_filename || "Document");
      media = `<a href="${safeUrl}" target="_blank" rel="noopener" style="display:block;margin-top:6px">📄 ${name}</a>`;
    }
    const isPlaceholder = m.media_type && /^\[(Image|Voice note|Video|Document)\]$/.test(m.text || "");
    const textHtml = isPlaceholder ? "" : escapeHtml(m.text);
    const canTranslate = m.sender === "customer" && textHtml;
    row.innerHTML = `<div class="msg-bubble"><span class="msg-label">${escapeHtml(label)}</span>${textHtml}${media}${canTranslate ? '<div><a href="#" data-translate="1" style="font-size:0.8rem">Translate</a><div data-out="1" style="font-size:0.85rem;margin-top:4px"></div></div>' : ""}</div>`;
    if (canTranslate) {
      const link = row.querySelector("[data-translate]");
      const out = row.querySelector("[data-out]");
      link.addEventListener("click", async (e) => {
        e.preventDefault();
        out.textContent = "Translating…";
        try {
          const r = await apiFetch(`/api/conversations/${conversationId}/assist`, { method: "POST", body: { action: "translate", messageId: m.id } });
          out.textContent = `${r.language ? r.language + ": " : ""}${r.translation}`;
        } catch (err) {
          out.textContent = "";
          showError(err.message);
        }
      });
    }
    messagesEl.appendChild(row);
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

replyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = replyInput.value.trim();
  if (!text) return;
  hideError();

  try {
    await apiFetch(`/api/conversations/${conversationId}/messages`, { method: "POST", body: { text } });
    replyInput.value = "";
    loadConversation();
  } catch (err) {
    if (err.queued) replyInput.value = ""; // saved for later: clearing avoids a double send
    showError(err.message);
  }
});

const attachBtn = document.getElementById("attach-btn");
const attachInput = document.getElementById("attach-input");
const MB = 1024 * 1024;
// What the owner can send from here. The Worker checks the same rules again.
const ATTACH_RULES = {
  "image/jpeg": { kind: "image", max: 5 * MB, big: "Image is too large (max 5 MB)." },
  "image/png": { kind: "image", max: 5 * MB, big: "Image is too large (max 5 MB)." },
  "image/webp": { kind: "image", max: 5 * MB, big: "Image is too large (max 5 MB)." },
  "video/mp4": { kind: "video", max: 16 * MB, big: "Video is too large (max 16 MB)." },
  "application/pdf": { kind: "document", max: 10 * MB, big: "Document is too large (max 10 MB)." },
};

attachBtn.addEventListener("click", () => attachInput.click());
attachInput.addEventListener("change", async () => {
  const file = attachInput.files[0];
  attachInput.value = "";
  if (!file) return;
  hideError();
  const rule = ATTACH_RULES[file.type];
  if (!rule) {
    showError("You can send JPEG, PNG or WebP images, MP4 video or PDF documents.");
    return;
  }
  if (file.size > rule.max) {
    showError(rule.big);
    return;
  }
  attachBtn.disabled = true;
  try {
    const publicUrl = await uploadFile(file, "chat");
    await apiFetch(`/api/conversations/${conversationId}/messages`, {
      method: "POST",
      body: { text: replyInput.value.trim(), mediaUrl: publicUrl, mediaKind: rule.kind, fileName: file.name },
    });
    replyInput.value = "";
    loadConversation();
  } catch (err) {
    showError(err.message);
  } finally {
    attachBtn.disabled = false;
  }
});

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (window.lamejs) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load the audio encoder"));
    document.head.appendChild(s);
  });
}

// Browser recordings (WebM or MP4) are converted to MP3, which WhatsApp accepts.
async function toMp3(blob) {
  await loadScriptOnce("../js/lame.min.js");
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ sampleRate: 44100 });
  let audio;
  try {
    audio = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    ctx.close();
  }
  const ch = audio.getChannelData(0);
  const pcm = new Int16Array(ch.length);
  for (let i = 0; i < ch.length; i++) {
    const v = Math.max(-1, Math.min(1, ch[i]));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const enc = new window.lamejs.Mp3Encoder(1, audio.sampleRate, 64);
  const parts = [];
  for (let i = 0; i < pcm.length; i += 1152) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + 1152));
    if (out.length) parts.push(new Uint8Array(out));
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  return new Blob(parts, { type: "audio/mpeg" });
}

let recIndicator = null;
let recTick = null;
let recCancelled = false;

function showRecIndicator() {
  if (!document.getElementById("rec-style")) {
    const st = document.createElement("style");
    st.id = "rec-style";
    st.textContent =
      ".rec-indicator{display:flex;align-items:center;gap:12px;padding:10px 14px;border-top:1px solid rgba(128,128,128,.25)}" +
      ".rec-wave{display:flex;align-items:center;gap:3px;height:28px}" +
      ".rec-wave span{width:4px;height:100%;background:#2dd4bf;border-radius:2px;animation:rec-bounce 1s ease-in-out infinite}" +
      ".rec-wave span:nth-child(2){animation-delay:.12s}.rec-wave span:nth-child(3){animation-delay:.24s}" +
      ".rec-wave span:nth-child(4){animation-delay:.36s}.rec-wave span:nth-child(5){animation-delay:.48s}" +
      ".rec-wave span:nth-child(6){animation-delay:.6s}.rec-wave span:nth-child(7){animation-delay:.72s}" +
      "@keyframes rec-bounce{0%,100%{transform:scaleY(.2)}50%{transform:scaleY(1)}}" +
      ".rec-time{font-variant-numeric:tabular-nums}" +
      ".rec-cancel{margin-left:auto;background:transparent;border:1px solid rgba(128,128,128,.5);color:inherit;border-radius:8px;padding:6px 12px}";
    document.head.appendChild(st);
  }
  recIndicator = document.createElement("div");
  recIndicator.className = "rec-indicator";
  recIndicator.innerHTML =
    '<div class="rec-wave"><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>' +
    '<span class="rec-time">0:00</span><button type="button" class="rec-cancel">Cancel</button>';
  replyForm.parentNode.insertBefore(recIndicator, replyForm);
  recIndicator.querySelector(".rec-cancel").addEventListener("click", () => {
    if (recorder && recorder.state === "recording") {
      recCancelled = true;
      recorder.stop();
    }
  });
  const t0 = Date.now();
  recTick = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    const el = recIndicator && recIndicator.querySelector(".rec-time");
    if (el) el.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }, 250);
}

function hideRecIndicator() {
  clearInterval(recTick);
  if (recIndicator) recIndicator.remove();
  recIndicator = null;
}

const micBtn = document.getElementById("mic-btn");
const MIC_IDLE = "\u{1F3A4}";
const MIC_STOP = "\u23F9";
let recorder = null;
let recStream = null;
let recChunks = [];
let recTimer = null;

// WhatsApp accepts MP4 or OGG audio, not WebM, so only those are recorded.
function pickAudioType() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

let micStarting = false;
window.addEventListener("pagehide", () => {
  try {
    if (recorder && recorder.state === "recording") { recCancelled = true; recorder.stop(); }
  } catch {}
  if (recStream) recStream.getTracks().forEach((t) => t.stop());
});

micBtn.addEventListener("click", async () => {
  hideError();
  if (recorder && recorder.state === "recording") {
    recorder.stop();
    return;
  }
  const mimeType = pickAudioType();
  if (!mimeType) {
    showError("This browser cannot record a format WhatsApp accepts. Send voice notes from WhatsApp instead.");
    return;
  }
  if (micStarting) return;
  micStarting = true;
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    micStarting = false;
    showError("Microphone access was denied.");
    return;
  }
  recChunks = [];
  try {
    recorder = new MediaRecorder(recStream, { mimeType });
  } catch {
    recStream.getTracks().forEach((t) => t.stop());
    micStarting = false;
    showError("Could not start recording.");
    return;
  }
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = async () => {
    clearTimeout(recTimer);
    recStream.getTracks().forEach((t) => t.stop());
    micBtn.textContent = MIC_IDLE;
    hideRecIndicator();
    if (recCancelled) return;
    const raw = new Blob(recChunks, { type: mimeType.split(";")[0] });
    if (raw.size < 1000) { showError("The recording was empty."); return; }
    micBtn.disabled = true;
    try {
      const mp3 = await toMp3(raw);
      if (mp3.size > MAX_IMAGE_BYTES) throw new Error("The recording is too long (max 5 MB).");
      const file = new File([mp3], "voice.mp3", { type: "audio/mpeg" });
      const publicUrl = await uploadFile(file, "chat");
      await apiFetch(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        body: { mediaUrl: publicUrl, mediaKind: "audio" },
      });
      loadConversation();
    } catch (err) {
      showError(err.message);
    } finally {
      micBtn.disabled = false;
    }
  };
  recorder.onerror = () => { try { recorder.stop(); } catch {} };
  try {
    recorder.start();
  } catch {
    recStream.getTracks().forEach((t) => t.stop());
    micStarting = false;
    showError("Could not start recording.");
    return;
  }
  micStarting = false;
  recCancelled = false;
  showRecIndicator();
  micBtn.textContent = MIC_STOP;
  // Safety stop at 2 minutes.
  recTimer = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, 120000);
});

function showError(msg) {
  errorText.textContent = msg;
  errorText.classList.add("visible");
}
function hideError() {
  errorText.classList.remove("visible");
}
function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}


// E4: where this chat came from, and where the customer first came from when that is different.
function renderSource(conv) {
  const el = document.getElementById("source-line");
  if (!el) return;
  const c = conv.customer || {};
  const here = conv.source ? sourceText(conv.source.channel || conv.channel || "whatsapp", conv.source.type, conv.source.details) : "";
  const first = c.first_source ? sourceText(c.first_channel || conv.channel || "whatsapp", c.first_source, c.first_source_details) : "";
  const lines = [];
  if (here) lines.push("Came from: " + here);
  if (first && first !== here) lines.push("First contact: " + first);
  el.textContent = lines.join("  |  ");
  el.style.display = lines.length ? "" : "none";
}

// Marketing consent selector (owner can mark a customer opted in / opted out).
const consentEl = document.getElementById("consent-select");
function renderConsent(customer) {
  if (!consentEl || !customer) return;
  consentEl.value = customer.opt_in_status || "unknown";
}
if (consentEl) {
  consentEl.addEventListener("change", async () => {
    const value = consentEl.value;
    consentEl.disabled = true;
    try {
      await apiFetch(`/api/conversations/${conversationId}/consent`, {
        method: "PATCH",
        body: { opt_in_status: value },
      });
    } catch (err) {
      showError(err.message);
      await loadConversation();
    }
    consentEl.disabled = false;
  });
}

// Answers the customer gave in a flow (customers.collected).
function renderCollected(customer) {
  let el = document.getElementById("collected-info");
  const entries = Object.entries((customer && customer.collected) || {});
  if (customer && customer.lead_status) entries.unshift(["Lead", `${customer.lead_status} (score ${customer.lead_score})`]);
  if (!entries.length) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement("div");
    el.id = "collected-info";
    el.style.cssText = "margin-top:6px;font-size:0.85rem";
    nameEl.parentElement.appendChild(el);
  }
  el.innerHTML = entries
    .map(([k, v]) => `<div><strong>${escapeHtmlC(k)}:</strong> ${escapeHtmlC(v)}</div>`)
    .join("");
}
function escapeHtmlC(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Follow-up reminders: BizMate pushes a notification when one is due.
const remWhen = document.getElementById("rem-when");
const remNote = document.getElementById("rem-note");
const remAddBtn = document.getElementById("rem-add");
const remListEl = document.getElementById("rem-list");
let remindersLoaded = false;

function toLocalInput(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
document.querySelectorAll("#reminders-card [data-quick]").forEach((b) =>
  b.addEventListener("click", () => {
    const d = new Date();
    if (b.dataset.quick === "1h") d.setHours(d.getHours() + 1);
    else if (b.dataset.quick === "2d") d.setDate(d.getDate() + 2);
    else {
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
    }
    remWhen.value = toLocalInput(d);
  })
);

async function loadReminders() {
  if (remindersLoaded || !conversationId) return;
  try {
    renderReminders(await apiFetch(`/api/conversations/${conversationId}/reminders`));
    remindersLoaded = true;
  } catch (err) {
    remListEl.textContent = `Could not load reminders: ${err.message}`;
  }
}

function renderReminders(list) {
  remListEl.innerHTML = "";
  if (!list.length) {
    remListEl.innerHTML = '<div class="item-meta">No open reminders.</div>';
    return;
  }
  for (const r of list) {
    const due = Date.parse(r.due_at) <= Date.now();
    const when = new Date(r.due_at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const card = document.createElement("div");
    card.className = "item-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">${escapeHtmlC(when)} ${due ? '<span class="badge">Due</span>' : ""}</div>
        ${r.note ? `<div class="item-desc">${escapeHtmlC(r.note)}</div>` : ""}
        <div class="item-actions"><button class="small-btn secondary-btn" data-action="done">${due ? "Done" : "Cancel"}</button></div>
      </div>`;
    card.querySelector('[data-action="done"]').addEventListener("click", () => finishReminder(r));
    remListEl.appendChild(card);
  }
}

remAddBtn.addEventListener("click", async () => {
  if (!remWhen.value) return showError("Pick a date and time for the reminder first.");
  const when = new Date(remWhen.value);
  if (Number.isNaN(when.getTime())) return showError("That date and time is not valid.");
  hideError();
  remAddBtn.disabled = true;
  try {
    await apiFetch(`/api/conversations/${conversationId}/reminders`, {
      method: "POST",
      body: { dueAt: when.toISOString(), note: remNote.value.trim() },
    });
    remWhen.value = "";
    remNote.value = "";
    remindersLoaded = false;
    await loadReminders();
  } catch (err) {
    showError(err.message);
  } finally {
    remAddBtn.disabled = false;
  }
});

async function finishReminder(r) {
  hideError();
  try {
    await apiFetch(`/api/conversations/${conversationId}/reminders/${r.id}/done`, { method: "POST" });
    remindersLoaded = false;
    await loadReminders();
  } catch (err) {
    showError(err.message);
  }
}

// Internal notes: staff only, kept in their own table, never sent to the customer.
const noteInput = document.getElementById("note-input");
const noteAddBtn = document.getElementById("note-add");
const notesListEl = document.getElementById("notes-list");
let notesLoaded = false;

async function loadNotes() {
  if (notesLoaded || !conversationId) return;
  try {
    renderNotes(await apiFetch(`/api/conversations/${conversationId}/notes`));
    notesLoaded = true;
  } catch (err) {
    notesListEl.textContent = `Could not load notes: ${err.message}`;
  }
}

function renderNotes(notes) {
  notesListEl.innerHTML = "";
  if (!notes.length) {
    notesListEl.innerHTML = '<div class="item-meta">No notes yet.</div>';
    return;
  }
  for (const n of notes) {
    const card = document.createElement("div");
    card.className = "item-card";
    const when = new Date(n.created_at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const who = n.author_name ? `${escapeHtmlC(n.author_name)} · ` : "";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-meta">${who}${escapeHtmlC(when)}</div>
        <div class="item-desc" style="white-space:pre-wrap">${highlightMentions(n.body, n.mentioned)}</div>
        <div class="item-actions"><button class="small-btn danger-btn" data-action="delete">Delete</button></div>
      </div>`;
    card.querySelector('[data-action="delete"]').addEventListener("click", () => removeNote(n));
    notesListEl.appendChild(card);
  }
}

noteAddBtn.addEventListener("click", async () => {
  const body = noteInput.value.trim();
  if (!body) return showError("Write the note first.");
  hideError();
  noteAddBtn.disabled = true;
  try {
    const sent = await apiFetch(`/api/conversations/${conversationId}/notes`, { method: "POST", body: { body, mentions: mentionsIn(body) } });
    noteInput.value = "";
    pickedMentions.clear();
    hideMentionPicker();
    if (sent && sent.mentioned && sent.mentioned.length) {
      const names = sent.mentioned.map((m) => m.name).join(", ");
      showMentionResult(sent.notified > 0 ? `Notified ${names}.` : `Saved. ${names} will see it next time they open this chat (no notification device).`);
    }
    notesLoaded = false;
    await loadNotes();
  } catch (err) {
    showError(err.message);
  } finally {
    noteAddBtn.disabled = false;
  }
});

async function removeNote(n) {
  if (!confirm("Delete this note?")) return;
  hideError();
  try {
    await apiFetch(`/api/conversations/${conversationId}/notes/${n.id}`, { method: "DELETE" });
    notesLoaded = false;
    await loadNotes();
  } catch (err) {
    showError(err.message);
  }
}

// E12: @mentions in notes. The picker lists the people who can open this chat. Tapping one writes
// "@Name " into the note and remembers the person; on save only the people whose "@Name" is still in
// the text are sent as mentions. The worker re-checks every one (and pushes to them).
const mentionBtn = document.getElementById("note-mention");
const mentionPicker = document.getElementById("mention-picker");
const pickedMentions = new Map(); // name -> uid
let mentionable = null;

async function loadMentionable() {
  if (mentionable) return mentionable;
  try {
    mentionable = await apiFetch(`/api/conversations/${conversationId}/mentionable`);
  } catch (err) {
    mentionable = [];
  }
  return mentionable;
}

function hideMentionPicker() {
  mentionPicker.style.display = "none";
  mentionPicker.innerHTML = "";
}

async function showMentionPicker() {
  const people = await loadMentionable();
  mentionPicker.innerHTML = "";
  if (!people.length) {
    mentionPicker.innerHTML = '<div class="item-meta">Nobody else can open this chat.</div>';
  }
  for (const p of people) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "small-btn secondary-btn";
    b.textContent = `@${p.name}`;
    b.addEventListener("click", () => insertMention(p));
    mentionPicker.appendChild(b);
  }
  mentionPicker.style.display = "flex";
}

function insertMention(p) {
  const text = noteInput.value;
  const pos = noteInput.selectionStart == null ? text.length : noteInput.selectionStart;
  // A "@" the person just typed is replaced, so it does not end up doubled.
  const start = pos > 0 && text[pos - 1] === "@" ? pos - 1 : pos;
  const before = text.slice(0, start);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const insert = `${lead}@${p.name} `;
  noteInput.value = before + insert + text.slice(pos);
  const caret = before.length + insert.length;
  noteInput.focus();
  noteInput.setSelectionRange(caret, caret);
  pickedMentions.set(p.name, p.uid);
  hideMentionPicker();
}

function mentionsIn(body) {
  const out = [];
  for (const [name, uid] of pickedMentions) if (body.includes(`@${name}`)) out.push(uid);
  return out;
}

function highlightMentions(body, mentioned) {
  let html = escapeHtmlC(body);
  for (const m of mentioned || []) {
    const tag = escapeHtmlC(`@${m.name}`);
    html = html.split(tag).join(`<strong style="color:#2563eb">${tag}</strong>`);
  }
  return html;
}

function showMentionResult(text) {
  const el = document.createElement("div");
  el.className = "item-meta";
  el.textContent = text;
  notesListEl.parentNode.insertBefore(el, notesListEl);
  setTimeout(() => el.remove(), 6000);
}

mentionBtn.addEventListener("click", () => {
  if (mentionPicker.style.display === "flex") hideMentionPicker();
  else showMentionPicker();
});
noteInput.addEventListener("input", () => {
  const pos = noteInput.selectionStart;
  if (pos && noteInput.value[pos - 1] === "@") showMentionPicker();
});

// E12: "Ali is replying". While this chat is open and visible, a heartbeat every 10 s tells the
// server we are here (and whether we typed in the last 10 s) and returns who else is. Failures are
// ignored on purpose: the warning is a courtesy and must never get in the way of replying.
const presenceBanner = document.getElementById("presence-banner");
let presenceStarted = false;
let lastKeyAt = 0;
let lastBeatAt = 0;

function renderPresence(others) {
  if (!others.length) {
    presenceBanner.style.display = "none";
    return;
  }
  const typing = others.filter((o) => o.typing).map((o) => o.name);
  const idle = others.filter((o) => !o.typing).map((o) => o.name);
  const parts = [];
  if (typing.length) parts.push(`${typing.join(" and ")} ${typing.length > 1 ? "are" : "is"} replying to this customer`);
  if (idle.length) parts.push(`${idle.join(" and ")} ${idle.length > 1 ? "have" : "has"} this chat open`);
  presenceBanner.textContent = parts.join(". ") + ".";
  presenceBanner.style.display = "block";
}

async function presenceBeat() {
  if (document.hidden || !conversationId) return;
  lastBeatAt = Date.now();
  try {
    const typing = Date.now() - lastKeyAt < 10000 && replyInput.value.trim() !== "";
    const r = await apiFetch(`/api/conversations/${conversationId}/presence`, { method: "POST", body: { typing } });
    renderPresence((r && r.others) || []);
  } catch (err) {
    // ignore
  }
}

function startPresence() {
  if (presenceStarted || !conversationId) return;
  presenceStarted = true;
  presenceBeat();
  setInterval(presenceBeat, 10000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) presenceBeat();
  });
  replyInput.addEventListener("input", () => {
    lastKeyAt = Date.now();
    if (Date.now() - lastBeatAt > 4000) presenceBeat(); // so the other person sees "replying" within seconds
  });
}

// Saved replies: pick one, it fills the reply box (not sent). Edit, then Send.
let currentCustomer = null;
let currentChannel = "whatsapp";
let savedReplies = null; // only the replies for this chat's channel (E9)
const CHAT_CHANNEL_LABEL = { whatsapp: "WhatsApp", web: "website chat", telegram: "Telegram" };
const savedSelect = document.getElementById("saved-select");
async function loadSavedReplies() {
  if (savedReplies) return;
  try {
    const all = await apiFetch("/api/saved-replies");
    savedReplies = all.filter((r) => !r.channel || r.channel === currentChannel);
  } catch (err) {
    savedReplies = null; // try again on the next render; the picker just stays empty
    return;
  }
  savedSelect.innerHTML = "";
  const first = document.createElement("option");
  first.value = "";
  first.textContent = savedReplies.length ? "Saved replies…" : `No saved replies for ${CHAT_CHANNEL_LABEL[currentChannel] || "this channel"} yet`;
  savedSelect.appendChild(first);
  for (const r of savedReplies) {
    const o = document.createElement("option");
    o.value = r.id;
    o.textContent = r.title;
    savedSelect.appendChild(o);
  }
}
savedSelect.addEventListener("change", () => {
  const r = (savedReplies || []).find((x) => x.id === savedSelect.value);
  savedSelect.value = "";
  if (!r) return;
  const text = fillSavedReply(r.body, currentCustomer);
  replyInput.value = replyInput.value.trim() ? `${replyInput.value.trim()} ${text}` : text;
  replyInput.focus();
});

// Reply help: suggest, polish, shorten, soften, translate the draft.
document.getElementById("assist-row").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-assist]");
  if (!btn) return;
  hideError();
  const kind = btn.dataset.assist;
  const draft = replyInput.value.trim();
  if (kind !== "suggest" && !draft) return showError("Type a draft first.");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Working…";
  try {
    const body = kind === "suggest" ? { action: "suggest" } : kind === "translate_out" ? { action: "translate_out", text: draft } : { action: "rewrite", text: draft, style: kind };
    const r = await apiFetch(`/api/conversations/${conversationId}/assist`, { method: "POST", body });
    replyInput.value = r.suggestion || r.text;
    replyInput.focus();
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});
