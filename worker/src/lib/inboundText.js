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
    const tapped = i.button_reply || i.list_reply || {};
    // F2: a tap on the product menu carries its own value ("bz:3", "bz:MENU"), so a long product
    // name cut to 24 characters in the list row never matters. Every other tap uses its title as before.
    const menu = typeof tapped.id === "string" ? /^bz:(\d{1,2}|menu|back|more)$/i.exec(tapped.id.trim()) : null;
    raw = menu ? menu[1] : tapped.title;
  }
  const text = typeof raw === "string" ? raw.trim() : "";
  return message.type === "text" ? text : text.slice(0, MAX_TAP_CHARS);
}
