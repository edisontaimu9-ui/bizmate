import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { numberActive } from "./planLimits.js";

// D1b: every lookup of "which WhatsApp number is this" reads whatsapp_numbers first.
// whatsapp_accounts is still written by the connect and disconnect routes and stays the
// fallback, so a missing table, a failed read or a number the mirror has not copied yet
// never stops sending or receiving. A fallback is logged. One number per business for now.

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

function fallbackNote(what, err) {
  console.error(`whatsapp_numbers read failed (${what}), using whatsapp_accounts: ${msg(err)}`);
}

// By Meta's phone number id (inbound webhook, sending, health).
export async function numberByPhoneId(env, phoneNumberId) {
  const id = typeof phoneNumberId === "string" ? phoneNumberId.trim() : String(phoneNumberId ?? "").trim();
  if (!id) return null;
  try {
    const row = await selectOne(env, "whatsapp_numbers", { phone_number_id: id });
    if (row) return row;
  } catch (err) {
    fallbackNote("phone_number_id", err);
  }
  return selectOne(env, "whatsapp_accounts", { phone_number_id: id });
}

// By the secret key in a business's own webhook URL. The caller checks the key format.
export async function numberByWebhookKey(env, key) {
  try {
    const row = await selectOne(env, "whatsapp_numbers", { webhook_key: key });
    if (row) return row;
  } catch (err) {
    fallbackNote("webhook_key", err);
  }
  return selectOne(env, "whatsapp_accounts", { webhook_key: key });
}

// The business's default number (its only number until D1c). A disconnected business has
// no whatsapp_numbers row, so this returns its whatsapp_accounts row with status disconnected.
export async function defaultNumberForBusiness(env, businessId) {
  try {
    const rows = await query(
      env,
      "SELECT * FROM whatsapp_numbers WHERE business_id = $1 ORDER BY is_default DESC, created_at LIMIT 1",
      [businessId]
    );
    if (rows[0]) return rows[0];
  } catch (err) {
    fallbackNote("business_id", err);
  }
  return selectOne(env, "whatsapp_accounts", { business_id: businessId });
}

// D1c: the number a reply to this chat must leave from. The conversation's own number
// (conversations.number_id, set from the number the customer last wrote to) when that
// number is still connected; otherwise the business default. A missing column, a deleted
// number or a failed read all end at the default, so a reply is never blocked by this.
export async function sendingNumberFor(env, businessId, conversation) {
  const numberId = conversation && conversation.number_id;
  if (numberId) {
    try {
      const row = await selectOne(env, "whatsapp_numbers", { id: numberId, business_id: businessId });
      if (row && row.status === "connected" && row.phone_number_id && (await numberActive(env, row))) return row; // G4b-2: a paused number is never sent from
    } catch (err) {
      fallbackNote("number_id", err);
    }
  }
  return defaultNumberForBusiness(env, businessId);
}

// For SQL that joins on the numbers. The same five columns from either source, so the
// calling SQL does not change. NUMBERS_SRC is whatsapp_numbers plus any whatsapp_accounts
// row the mirror has not copied; ACCOUNTS_SRC is the old single table.
const COLS = "business_id, phone_number_id, waba_id, status, access_token_enc";
export const NUMBERS_SRC =
  `(SELECT ${COLS} FROM whatsapp_numbers UNION ALL SELECT ${COLS} FROM whatsapp_accounts x0 ` +
  "WHERE x0.phone_number_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM whatsapp_numbers n0 WHERE n0.phone_number_id = x0.phone_number_id))";
export const ACCOUNTS_SRC = `(SELECT ${COLS} FROM whatsapp_accounts WHERE phone_number_id IS NOT NULL)`;

// build(src) returns the SQL text with src where the table used to be. Tries the new
// source, and runs the old one if that query fails (for example the table is missing).
export async function queryWithNumbers(env, build, params = []) {
  try {
    return await query(env, build(NUMBERS_SRC), params);
  } catch (err) {
    fallbackNote("sql", err);
    return query(env, build(ACCOUNTS_SRC), params);
  }
}

// D5: which number a template call, send, schedule or sequence uses.
// numberId is a whatsapp_numbers.id. Empty means the business default number, exactly as
// before D5 (whatsapp_accounts). A garbage value is refused; an id that is not a connected
// number of THIS business is refused, so a request can never reach another business's number.
const NUMBER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function cleanNumberId(v) {
  const s = v == null ? "" : String(v).trim();
  if (!s) return "";
  if (!NUMBER_ID_RE.test(s)) throw new HttpError("number must be a number id", 422);
  return s.toLowerCase();
}

// Returns { phone_number_id, waba_id } for the chosen number, or the default account row.
export async function templateAccountFor(env, businessId, numberId) {
  const id = cleanNumberId(numberId);
  if (!id) return selectOne(env, "whatsapp_accounts", { business_id: businessId });
  let rows;
  try {
    rows = await query(
      env,
      "SELECT phone_number_id, waba_id FROM whatsapp_numbers WHERE id = $1::uuid AND business_id = $2 AND status = 'connected'",
      [id, businessId]
    );
  } catch (err) {
    console.error("whatsapp_numbers read failed (template number):", msg(err));
    throw new HttpError("Could not read your WhatsApp numbers. Try again.", 503);
  }
  if (!rows.length) throw new HttpError("That WhatsApp number is not connected any more. Pick another number.", 422);
  return rows[0];
}
