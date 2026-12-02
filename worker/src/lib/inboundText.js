// Turns a tapped button or list choice into plain text, so it goes through the
// same pipeline as a typed message (stored in the chat, assistant or human
// handoff, push, consent keywords). Returns "" for anything else.
//  - type "button": a quick-reply button on a template message.
//  - type "interactive": a reply button or list row on an interactive message.
// Plain text is returned trimmed. Images and voice notes are handled elsewhere.
const MAX_TAP_CHARS = 200;

export function inboundText(message) {
  if (!message || typeof message !== "object") return "";
  let raw = "";
  if (message.type === "text") {
    raw = message.text?.body;
  } else if (message.type === "button") {
    raw = message.button?.text || message.button?.payload;
  } else if (message.type === "interactive") {
    const i = message.interactive || {};
    raw = i.button_reply?.title || i.list_reply?.title;
  }
  const text = typeof raw === "string" ? raw.trim() : "";
  return message.type === "text" ? text : text.slice(0, MAX_TAP_CHARS);
}
