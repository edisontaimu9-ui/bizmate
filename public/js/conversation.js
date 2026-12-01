import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";
import { uploadFile } from "./upload.js?v=2";

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../index.html";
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
  } catch (err) {
    showError(err.message);
  }
}

function render(conv) {
  const name = conv.customer?.name || conv.customer?.whatsapp_number || "Unknown customer";
  nameEl.textContent = name;
  badgeEl.textContent = conv.status;
  badgeEl.className = `status-badge ${conv.status}`;

  renderControls(conv.status);
  renderMessages(conv.messages || []);

  // Reply form only makes sense once the owner has actually taken over —
  // sending owner messages while the assistant is still active would be
  // confusing (customer would get two different "voices").
  replyForm.style.display = conv.status === "human" ? "flex" : "none";
  replyHint.textContent =
    conv.status === "assistant"
      ? "The assistant is currently handling this conversation. Take over to reply yourself."
      : conv.status === "closed"
      ? "This conversation is closed."
      : "";
}

function renderControls(status) {
  controlsEl.innerHTML = "";

  if (status === "assistant") {
    controlsEl.appendChild(makeButton("Take over conversation", "secondary-btn", () => setStatus("human")));
  }
  if (status === "human") {
    controlsEl.appendChild(makeButton("Return to assistant", "secondary-btn", () => setStatus("assistant")));
  }
  if (status !== "closed") {
    controlsEl.appendChild(makeButton("Close conversation", "danger-btn", () => setStatus("closed")));
  } else {
    controlsEl.appendChild(makeButton("Reopen (to assistant)", "secondary-btn", () => setStatus("assistant")));
  }
}

function makeButton(label, cls, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `small-btn ${cls}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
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
    const label = m.sender === "customer" ? "Customer" : m.sender === "owner" ? "You" : "Assistant";
    let media = "";
    const safeUrl = typeof m.media_url === "string" && m.media_url.startsWith("https://") ? escapeHtml(m.media_url) : "";
    if (safeUrl && m.media_type === "image") {
      media = `<a href="${safeUrl}" target="_blank" rel="noopener"><img src="${safeUrl}" alt="Image" loading="lazy" style="display:block;max-width:100%;max-height:320px;border-radius:8px;margin-top:6px"></a>`;
    } else if (safeUrl && m.media_type === "audio") {
      media = `<audio controls preload="none" src="${safeUrl}" style="display:block;max-width:100%;margin-top:6px"></audio>`;
    }
    const isPlaceholder = m.media_type && /^\[(Image|Voice note)\]$/.test(m.text || "");
    const textHtml = isPlaceholder ? "" : escapeHtml(m.text);
    row.innerHTML = `<div class="msg-bubble"><span class="msg-label">${label}</span>${textHtml}${media}</div>`;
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
    showError(err.message);
  }
});

const attachBtn = document.getElementById("attach-btn");
const attachInput = document.getElementById("attach-input");
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

attachBtn.addEventListener("click", () => attachInput.click());
attachInput.addEventListener("change", async () => {
  const file = attachInput.files[0];
  attachInput.value = "";
  if (!file) return;
  hideError();
  if (!IMAGE_TYPES.includes(file.type)) {
    showError("Only JPEG, PNG or WebP images can be sent.");
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    showError("Image is too large (max 5 MB).");
    return;
  }
  attachBtn.disabled = true;
  try {
    const publicUrl = await uploadFile(file, "chat");
    await apiFetch(`/api/conversations/${conversationId}/messages`, {
      method: "POST",
      body: { text: replyInput.value.trim(), mediaUrl: publicUrl },
    });
    replyInput.value = "";
    loadConversation();
  } catch (err) {
    showError(err.message);
  } finally {
    attachBtn.disabled = false;
  }
});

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
  for (const t of ["audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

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
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    showError("Microphone access was denied.");
    return;
  }
  recChunks = [];
  recorder = new MediaRecorder(recStream, { mimeType });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = async () => {
    clearTimeout(recTimer);
    recStream.getTracks().forEach((t) => t.stop());
    micBtn.textContent = MIC_IDLE;
    const type = mimeType.split(";")[0];
    const blob = new Blob(recChunks, { type });
    if (blob.size < 1000) { showError("The recording was empty."); return; }
    if (blob.size > MAX_IMAGE_BYTES) { showError("The recording is too long (max 5 MB)."); return; }
    micBtn.disabled = true;
    try {
      const file = new File([blob], type === "audio/mp4" ? "voice.m4a" : "voice.ogg", { type });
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
  recorder.start();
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
