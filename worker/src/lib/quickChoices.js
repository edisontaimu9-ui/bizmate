// E6b: tap-to-answer. The flow and booking engines ask numbered questions in plain text
// ("1. Haircut", "Reply with the number."). This turns such a message into tap buttons.
// A tap sends the same text the customer would have typed (the number, or CANCEL), so the
// engines are unchanged and the numbered text stays in the message as the fallback.
//
// Pure: no database, no network. Returns [{ label, value }] or null when the text is not a
// numbered question. Strict on purpose, so an ordinary numbered list in an assistant answer
// never gets buttons: the "reply with the number" line must be there and the numbers must run
// 1, 2, 3 ... without a gap.

const HINT_RE = /\breply with (the number|one of the numbers)\b/i;
const ITEM_RE = /^(\d{1,2})\.\s+(\S.*)$/;
const MAX_CHOICES = 12;
const LABEL_MAX = 60;

export const CHOICE_VALUE_RE = /^(\d{1,2}|CANCEL)$/;

function shorten(label) {
  const t = label.replace(/\s+/g, " ").trim();
  return t.length > LABEL_MAX ? t.slice(0, LABEL_MAX - 3).trimEnd() + "..." : t;
}

export function extractChoices(text) {
  if (typeof text !== "string" || !HINT_RE.test(text)) return null;
  const lines = text.split("\n").map((l) => l.trim());

  // The numbered lines must be one unbroken block.
  let first = -1;
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (ITEM_RE.test(lines[i])) {
      if (first === -1) first = i;
      if (last !== -1 && i !== last + 1) return null; // a second block
      last = i;
    }
  }
  if (first === -1) return null;

  const out = [];
  for (let i = first; i <= last; i++) {
    const m = ITEM_RE.exec(lines[i]);
    if (!m || Number(m[1]) !== out.length + 1) return null; // gap or not starting at 1
    out.push({ label: shorten(m[2]), value: String(out.length + 1) });
  }
  if (out.length < 2 || out.length > MAX_CHOICES) return null;

  // Booking also says "or CANCEL": give that its own button.
  if (/\bor CANCEL\b/.test(text)) out.push({ label: "Cancel", value: "CANCEL" });
  return out;
}
