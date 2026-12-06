// D7/D8: one line of text for a message typed in the WhatsApp Business app (an echo) or
// found in the imported history. The messages table needs text, and these messages are
// never sent to the assistant. Media is shown as a short label: the file itself is not
// downloaded (its Meta media id only works for a short time).

const MAX = 4000;

function clip(s) {
  return String(s ?? "").trim().slice(0, MAX);
}

export function appMessageText(m) {
  if (!m || typeof m !== "object") return "";
  const t = m.type;
  if (t === "text") return clip(m.text && m.text.body);
  const cap = (obj) => (obj && obj.caption ? ` ${clip(obj.caption)}` : "");
  if (t === "image") return `[Photo]${cap(m.image)}`.trim();
  if (t === "video") return `[Video]${cap(m.video)}`.trim();
  if (t === "audio") return "[Voice note]";
  if (t === "document") {
    const name = m.document && m.document.filename ? `: ${clip(m.document.filename).slice(0, 120)}` : "";
    return `[Document${name}]${cap(m.document)}`.trim();
  }
  if (t === "sticker") return "[Sticker]";
  if (t === "location") return "[Location]";
  if (t === "contacts") return "[Contact card]";
  if (t === "reaction") return "";
  if (t === "template") return `[Template message${m.template && m.template.name ? ": " + clip(m.template.name).slice(0, 80) : ""}]`;
  if (t === "interactive") {
    const i = m.interactive || {};
    const body = (i.body && i.body.text) || (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || "";
    return body ? clip(body) : "[Interactive message]";
  }
  if (t === "button") return clip(m.button && (m.button.text || m.button.payload));
  if (t === "media_placeholder") return "[Media from the WhatsApp Business app, not imported]";
  return "";
}
