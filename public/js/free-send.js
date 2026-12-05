import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";
import { uploadFile } from "./upload.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// Free-form messages (no template): image, video, document, reply buttons, list,
// link button. Meta only delivers them inside the 24 hour window. Recipients are
// the contacts selected in the Send a template card above.

const CHUNK = 5; // matches the server limit per request
const SEND_NOW_MAX = 100;
const WINDOW_MS = 24 * 60 * 60 * 1000;

const $ = (id) => document.getElementById(id);
const kindEl = $("fs-kind");
const textEl = $("fs-text");
const textLabelEl = $("fs-text-label");
const mediaBox = $("fs-media-box");
const mediaUrlEl = $("fs-media-url");
const mediaFileEl = $("fs-media-file");
const mediaNoteEl = $("fs-media-note");
const ifaceBox = $("fs-iface-box");
const headerEl = $("fs-header");
const footerEl = $("fs-footer");
const buttonsBox = $("fs-buttons-box");
const listBox = $("fs-list-box");
const ctaBox = $("fs-cta-box");
const fallbackEl = $("fs-fallback");
const windowEl = $("fs-window");
const sendBtn = $("fs-send");
const errEl = $("fs-error");
const statusEl = $("fs-status");
const resultsEl = $("fs-results");

let mediaFilename = "";

const MEDIA = {
  image: { accept: "image/jpeg,image/png", note: "JPEG or PNG, up to 5 MB." },
  video: { accept: "video/mp4", note: "MP4, up to 16 MB." },
  document: { accept: "application/pdf", note: "PDF, up to 5 MB." },
};

function state() {
  return window.bizmateSendState || null;
}

function isInteractive(k) {
  return k === "buttons" || k === "list" || k === "cta_url";
}

function syncKind() {
  const k = kindEl.value;
  const media = Boolean(MEDIA[k]);
  mediaBox.style.display = media ? "" : "none";
  ifaceBox.style.display = isInteractive(k) ? "" : "none";
  $("fs-footer-box").style.display = isInteractive(k) ? "" : "none";
  textEl.maxLength = k === "list" ? 4096 : 1024; // the limits WhatsApp sets for each type
  buttonsBox.style.display = k === "buttons" ? "" : "none";
  listBox.style.display = k === "list" ? "" : "none";
  ctaBox.style.display = k === "cta_url" ? "" : "none";
  textLabelEl.textContent = media ? "Caption (optional)" : "Message text";
  if (media) {
    mediaFileEl.accept = MEDIA[k].accept;
    mediaNoteEl.textContent = MEDIA[k].note + " Upload a file or paste a public https link.";
  }
  mediaUrlEl.value = "";
  mediaFilename = "";
  mediaFileEl.value = "";
  errEl.textContent = "";
}

mediaUrlEl.addEventListener("input", () => {
  mediaFilename = "";
});

mediaFileEl.addEventListener("change", async () => {
  const f = mediaFileEl.files && mediaFileEl.files[0];
  if (!f) return;
  mediaNoteEl.textContent = "Uploading...";
  try {
    mediaUrlEl.value = await uploadFile(f, "campaign");
    mediaFilename = f.name || "";
    mediaNoteEl.textContent = "Uploaded. " + MEDIA[kindEl.value].note;
  } catch (err) {
    mediaNoteEl.textContent = err && err.message ? err.message : String(err);
  }
});

// How many of the selected contacts can receive a free-form message right now.
function refreshWindow() {
  const st = state();
  if (!st) return;
  const byId = new Map((st.contacts || []).map((c) => [c.id, c]));
  let open = 0;
  let total = 0;
  for (const id of st.selected) {
    const c = byId.get(id);
    if (!c) continue;
    total++;
    const t = c.last_message_at ? new Date(c.last_message_at).getTime() : NaN;
    if (Number.isFinite(t) && Date.now() - t <= WINDOW_MS) open++;
  }
  windowEl.textContent =
    total === 0
      ? "Select recipients in the Send a template card above."
      : `${open} of ${total} selected contact(s) messaged you in the last 24 hours. The others are skipped (use a template for them).`;
}
setInterval(refreshWindow, 1500);

function lines(el) {
  return el.value.split("\n").map((s) => s.trim()).filter(Boolean);
}

function build() {
  const kind = kindEl.value;
  const body = { kind, text: textEl.value, fallback: fallbackEl.value };
  if (MEDIA[kind]) {
    body.mediaUrl = mediaUrlEl.value.trim();
    if (!/^https:\/\//i.test(body.mediaUrl)) throw new Error(`Add the ${kind}: an https link or an uploaded file.`);
    if (kind === "document") body.filename = mediaFilename;
    return body;
  }
  if (!textEl.value.trim()) throw new Error("Write the message text.");
  body.header = headerEl.value;
  body.footer = footerEl.value;
  if (kind === "buttons") {
    body.buttons = [$("fs-b1").value, $("fs-b2").value, $("fs-b3").value].map((s) => s.trim()).filter(Boolean);
    if (body.buttons.length === 0) throw new Error("Add at least one reply button.");
  } else if (kind === "list") {
    body.listButton = $("fs-list-btn").value;
    body.rows = lines($("fs-rows")).map((l) => {
      const i = l.indexOf("|");
      return i === -1 ? { title: l, description: "" } : { title: l.slice(0, i).trim(), description: l.slice(i + 1).trim() };
    });
    if (!body.listButton.trim()) throw new Error("Write the text of the button that opens the list.");
    if (body.rows.length === 0) throw new Error("Add at least one list item, one per line.");
  } else {
    body.ctaLabel = $("fs-cta-label").value;
    body.ctaUrl = $("fs-cta-url").value.trim();
    if (!body.ctaLabel.trim()) throw new Error("Write the link button text.");
    if (!/^https:\/\//i.test(body.ctaUrl)) throw new Error("The link must start with https://");
  }
  return body;
}

function addResult(r) {
  const div = document.createElement("div");
  div.className = `res-row res-${r.outcome}`;
  const who = r.name ? `${r.name} (${r.number})` : r.number || r.contactId;
  div.textContent = `${who}: ${r.outcome}. ${r.detail}`;
  resultsEl.appendChild(div);
}

sendBtn.addEventListener("click", async () => {
  errEl.textContent = "";
  resultsEl.innerHTML = "";
  statusEl.textContent = "";
  const st = state();
  const ids = st ? [...st.selected] : [];
  if (ids.length === 0) {
    errEl.textContent = "Select at least one contact in the Send a template card above.";
    return;
  }
  if (ids.length > SEND_NOW_MAX) {
    errEl.textContent = `This sends right now and is limited to ${SEND_NOW_MAX} contacts. You selected ${ids.length}.`;
    return;
  }
  let body;
  try {
    body = build();
  } catch (err) {
    errEl.textContent = err.message;
    return;
  }
  const ok = window.confirm(
    `Send this ${kindEl.options[kindEl.selectedIndex].text.toLowerCase()} to ${ids.length} contact(s)?\n\nOnly contacts who messaged you in the last 24 hours receive it, the rest are skipped. This cannot be undone.`
  );
  if (!ok) return;

  sendBtn.disabled = true;
  let accepted = 0, failed = 0, skipped = 0, windowSkips = 0;
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      statusEl.textContent = `Sending ${Math.min(i + CHUNK, ids.length)} of ${ids.length}...`;
      const data = await apiFetch("/api/messages/send", { method: "POST", body: { ...body, contactIds: chunk, numberId: (window.bizmateNumber && window.bizmateNumber.get()) || "" } });
      let chunkAccepted = 0, chunkFailed = 0;
      for (const r of data.results || []) {
        addResult(r);
        if (r.outcome === "accepted") { accepted++; chunkAccepted++; }
        else if (r.outcome === "failed") { failed++; chunkFailed++; }
        else { skipped++; if (r.reason === "window") windowSkips++; }
      }
      if (chunkFailed > 0 && chunkAccepted === 0) {
        errEl.textContent = "Stopped: a whole batch failed. Read the errors below before trying again.";
        break;
      }
    }
  } catch (err) {
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    sendBtn.disabled = false;
    statusEl.textContent = `Done. Accepted by Meta: ${accepted}. Failed: ${failed}. Skipped: ${skipped}${windowSkips ? ` (${windowSkips} outside the 24 hour window)` : ""}.`;
  }
});

kindEl.addEventListener("change", syncKind);
syncKind();
refreshWindow();
