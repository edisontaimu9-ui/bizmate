import { query } from "./db.js";
import { HttpError } from "./http.js";

// E9b: owner-set start chips. A short list of quick reply buttons ({ label, text }) the owner
// chooses: the website chat shows them under the greeting of a new chat, and Telegram shows them
// as a keyboard under the reply to /start. A tap sends the chip's text as a normal customer
// message, so the assistant, keyword rules, flows and booking answer it like typed text.
//
// Stored as one jsonb list per business in start_chips (no row means no chips). Every chip has a
// short id so a Telegram button can point at it (callback_data c:<id>, far under Telegram's 64
// byte limit). The tap looks the text up here, so a forged or old payload can never make the bot
// send arbitrary text on a customer's behalf. Reads never throw: a missing table or a Neon error
// just means no chips, so a customer is never blocked by this feature.

export const MAX_CHIPS = 4;
export const LABEL_MAX = 30;
export const TEXT_MAX = 200;
const ID_RE = /^[a-f0-9]{8}$/;
export const CHIP_TAP_RE = /^c:([a-f0-9]{8})$/;

// Line breaks become spaces, so what is saved is exactly what is shown and sent.
const oneLine = (s) => String(s ?? "").replace(/\s*[\r\n]+\s*/g, " ").replace(/[ \t]+/g, " ").trim();

function newId() {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// What a stored value may look like when read back (ignores anything malformed).
function normalize(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const c of value) {
    if (!c || typeof c !== "object") continue;
    if (!ID_RE.test(String(c.id)) || typeof c.label !== "string" || typeof c.text !== "string") continue;
    if (!c.label.trim() || !c.text.trim()) continue;
    out.push({ id: c.id, label: c.label.slice(0, LABEL_MAX), text: c.text.slice(0, TEXT_MAX) });
    if (out.length >= MAX_CHIPS) break;
  }
  return out;
}

// The business's chips, in order. Never throws.
export async function loadStartChips(env, businessId) {
  try {
    const rows = await query(env, "select chips from start_chips where business_id = $1", [businessId]);
    return normalize(rows[0] && rows[0].chips);
  } catch (err) {
    console.error("start_chips read failed (no chips shown):", err instanceof Error ? err.message : String(err));
    return [];
  }
}

// Checks what the owner sent and returns the list to store. Rows with an empty label and an empty
// text are dropped (an unfilled row on the page). A chip keeps its id when the owner sends back
// the id of an existing chip, so old Telegram keyboards keep working after an edit.
export function cleanChips(input, existing = []) {
  if (!Array.isArray(input)) throw new HttpError("chips must be a list", 422);
  const rows = input.filter((r) => !(r && typeof r === "object" && !oneLine(r.label) && !oneLine(r.text)));
  if (rows.length > MAX_CHIPS) throw new HttpError(`You can have at most ${MAX_CHIPS} buttons`, 422);
  const known = new Set(existing.map((c) => c.id));
  const labels = new Set();
  const ids = new Set();
  return rows.map((raw) => {
    if (!raw || typeof raw !== "object") throw new HttpError("Each button needs a label and a text", 422);
    const label = oneLine(raw.label);
    const text = oneLine(raw.text);
    if (!label) throw new HttpError("Every button needs a label", 422);
    if (label.length > LABEL_MAX) throw new HttpError(`A label can be at most ${LABEL_MAX} characters`, 422);
    if (!text) throw new HttpError(`The button "${label}" needs the text it sends`, 422);
    if (text.length > TEXT_MAX) throw new HttpError(`The text of "${label}" can be at most ${TEXT_MAX} characters`, 422);
    const key = label.toLowerCase();
    if (labels.has(key)) throw new HttpError(`Two buttons are called "${label}". Give each one its own label.`, 422);
    labels.add(key);
    let id = typeof raw.id === "string" && ID_RE.test(raw.id) && known.has(raw.id) && !ids.has(raw.id) ? raw.id : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    return { id, label, text };
  });
}

// Saves the whole list (an empty list clears it). Throws on a database error; the route turns it
// into a clear message.
export async function saveStartChips(env, businessId, chips, uid) {
  await query(
    env,
    "insert into start_chips (business_id, chips, updated_by) values ($1, $2::jsonb, $3) " +
      "on conflict (business_id) do update set chips = excluded.chips, updated_by = excluded.updated_by, updated_at = now()",
    [businessId, JSON.stringify(chips), uid ? String(uid) : null]
  );
}

// The Telegram keyboard for the welcome: one button per chip, pointing at the chip by id.
export function telegramChipChoices(chips) {
  return chips.map((c) => ({ label: c.label, data: `c:${c.id}` }));
}
