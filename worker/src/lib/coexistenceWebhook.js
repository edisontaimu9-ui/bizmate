import { query, selectOne, updateOne } from "./db.js";
import { numberByPhoneId } from "./numberLookup.js";
import { normalizePhone } from "./phone.js";
import { findOrCreateCustomer, findOrCreateActiveConversation } from "./conversationHelpers.js";
import { appMessageText } from "./appMessageText.js";
import { pushToBusiness } from "./webpush.js";
import { noteEvent } from "./events.js";

// D7 and D8: the webhook fields Meta sends for a number that is in use with BOTH the
// WhatsApp Business app and the Cloud API ("coexistence"):
//   smb_message_echoes  a message the owner typed in the Business app (mirrored, D7)
//   history             the one-time import of the Business app chat history (D8)
//   smb_app_state_sync  the owner's phone contacts (names only, nobody is created)
//   account_update      the connection was removed, offboarded or came back
// Every handler logs and swallows its own errors: the webhook must still answer 200.

const ZERO = "00000000-0000-0000-0000-000000000000";
export const COEXISTENCE_FIELDS = new Set(["smb_message_echoes", "history", "smb_app_state_sync", "account_update"]);
const HISTORY_DECLINED = 2593109;
const SLICE = 500;
// One webhook may describe thousands of messages. Workers Free allows 50 subrequests per
// request and every database call is one, so one webhook imports at most this many.
const DEFAULT_CAP = 4000;

function msgOf(err) {
  return err instanceof Error ? err.message : String(err);
}

function unixToIso(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

// Same rule as inbound customer messages: a number with its own manual Meta app belongs on
// its own URL, a shared or Facebook-connected (embedded) number on the shared endpoint.
async function acceptedNumber(env, phoneNumberId, scopedAccount) {
  if (!phoneNumberId) return null;
  if (scopedAccount) {
    if (String(phoneNumberId) === String(scopedAccount.phone_number_id)) return scopedAccount;
    const other = await numberByPhoneId(env, phoneNumberId);
    return other && other.business_id === scopedAccount.business_id && other.status === "connected" ? other : null;
  }
  const account = await numberByPhoneId(env, phoneNumberId);
  if (!account || account.status !== "connected") return null;
  if (account.access_token_enc && account.connection !== "embedded") return null;
  return account;
}

// Returns true when the change was one of ours (so the caller skips the message path).
export async function handleCoexistenceChange(env, entry, change, scopedAccount = null) {
  const field = change && change.field;
  if (!COEXISTENCE_FIELDS.has(field)) return false;
  try {
    const value = change.value || {};
    if (field === "account_update") {
      if (!scopedAccount) await handleAccountUpdate(env, entry, value);
      return true;
    }
    const account = await acceptedNumber(env, value.metadata && value.metadata.phone_number_id, scopedAccount);
    if (!account) {
      console.error(`WhatsApp webhook: ${field} for a number that is not connected here`);
      return true;
    }
    if (field === "smb_message_echoes") await handleEchoes(env, account, value);
    else if (field === "history") await handleHistory(env, account, value);
    else if (field === "smb_app_state_sync") await handleContactSync(env, account, value);
  } catch (err) {
    console.error(`WhatsApp webhook ${field} failed:`, msgOf(err));
  }
  return true;
}

// ---------------------------------------------------------------- D7: echoes

async function handleEchoes(env, account, value) {
  for (const echo of value.message_echoes || []) {
    try {
      await storeEcho(env, account, echo, value.contacts);
    } catch (err) {
      console.error("echo not stored:", msgOf(err));
    }
  }
}

// A message the owner typed in the WhatsApp Business app. It is stored as an owner message
// in the customer's chat on this number. The assistant then stays quiet on that chat
// (it becomes a human chat), because a person is talking. It is never routed to an agent.
async function storeEcho(env, account, echo, contacts) {
  const businessId = account.business_id;
  const phone = normalizePhone(echo.to || (contacts || []).find((c) => c && c.wa_id)?.wa_id);
  if (!phone) {
    console.error("echo skipped: the customer's phone number was not in the webhook");
    return;
  }
  const text = appMessageText(echo);
  if (!text) return;

  if (echo.id) {
    const seen = await selectOne(env, "messages", { business_id: businessId, whatsapp_message_id: echo.id });
    if (seen) return; // Meta retried
  }

  const name = (contacts || []).find((c) => c && c.wa_id === echo.to)?.profile?.name || null;
  const customer = await findOrCreateCustomer(env, businessId, phone, name);
  let conversation = await findOrCreateActiveConversation(env, businessId, customer.id, account.id || null);

  const createdAt = unixToIso(echo.timestamp) || new Date().toISOString();
  try {
    await query(
      env,
      "insert into messages (business_id, conversation_id, sender, text, whatsapp_message_id, source, created_at) " +
        "values ($1::uuid, $2::uuid, 'owner', $3, $4, 'business_app', $5::timestamptz)",
      [businessId, conversation.id, text, echo.id || null, createdAt]
    );
  } catch (err) {
    if (/unique|duplicate/i.test(msgOf(err))) return;
    if (/source/.test(msgOf(err))) {
      console.error("echo not stored, run the D6 to D8 SQL (messages.source):", msgOf(err));
      return;
    }
    throw err;
  }

  const patch = { last_message_preview: text.slice(0, 200), last_message_at: createdAt };
  if (conversation.status === "assistant") patch.status = "human";
  await updateOne(env, "conversations", { id: conversation.id, business_id: businessId }, patch);
  // H2: the echo was stored before the chat switched to human, so stamp the staff reply again now; the chat then counts as with team, not waiting.
  if (patch.status) await noteEvent(env, businessId, conversation.id, "handoff", { reason: "replied_in_app", actor: "owner-phone" });
  if (patch.status) await query(env, "update conversations set last_staff_reply_at = now() where id = $1::uuid", [conversation.id]).catch((e) => console.error("staff reply stamp failed", msgOf(e)));
  await updateOne(env, "customers", { id: customer.id }, { last_message_at: createdAt });
}

// -------------------------------------------------------------- D8: history

async function handleHistory(env, account, value) {
  const blocks = value.history || [];
  const businessDigits = normalizePhone(value.metadata && value.metadata.display_phone_number);
  let budget = Math.max(500, Number(env.HISTORY_MESSAGES_PER_WEBHOOK) || DEFAULT_CAP);

  for (const block of blocks) {
    const errors = block && block.errors;
    if (Array.isArray(errors) && errors.length) {
      const declined = errors.some((e) => Number(e && e.code) === HISTORY_DECLINED);
      await setHistory(env, account, { status: declined ? "declined" : "failed" });
      if (!declined) console.error("history sync error:", JSON.stringify(errors).slice(0, 500));
      continue;
    }

    const progress = Number(block && block.metadata && block.metadata.progress);
    const rows = [];
    const phones = new Map();
    let skippedThreads = 0;
    for (const thread of (block && block.threads) || []) {
      const phone = normalizePhone(thread && (thread.id || (thread.context && thread.context.wa_id)));
      if (!phone) {
        skippedThreads++; // the customer's number is hidden (username only): cannot be matched
        continue;
      }
      for (const m of thread.messages || []) {
        const text = appMessageText(m);
        if (!text || !m.id) continue;
        const fromDigits = normalizePhone(m.from);
        const isBusiness = Boolean(m.to) || (businessDigits && fromDigits === businessDigits);
        rows.push({ phone, sender: isBusiness ? "owner" : "customer", text, wamid: String(m.id), ts: Number(m.timestamp) || 0 });
        phones.set(phone, true);
      }
    }
    if (skippedThreads) console.error(`history: ${skippedThreads} chats skipped, customer phone number not shared`);

    let kept = rows;
    if (rows.length > budget) {
      console.error(`history: ${rows.length - budget} messages over the per-webhook limit were not imported`);
      kept = rows.slice(0, budget);
    }
    budget -= kept.length;

    const inserted = await importRows(env, account, kept, [...phones.keys()]);
    await setHistory(env, account, {
      status: progress >= 100 ? "complete" : "syncing",
      progress: Number.isFinite(progress) ? Math.min(100, Math.max(0, Math.round(progress))) : null,
      threads: phones.size,
      messages: inserted,
    });
  }
}

// Bulk SQL on purpose: a few queries per webhook whatever its size. The imported chats are
// always CLOSED (the assistant is never woken, nothing counts as an open or assigned
// chat); messages are stored once per WhatsApp message id, so a repeated or overlapping
// import never doubles anything.
async function importRows(env, account, rows, phones) {
  if (!rows.length) return 0;
  const businessId = account.business_id;
  const numberId = account.id || null;

  for (let i = 0; i < phones.length; i += 1000) {
    const batch = JSON.stringify(phones.slice(i, i + 1000).map((phone) => ({ phone })));
    await query(
      env,
      "insert into customers (business_id, whatsapp_number) select $1::uuid, t.phone from jsonb_to_recordset($2::jsonb) as t(phone text) " +
        "on conflict (business_id, whatsapp_number) do nothing",
      [businessId, batch]
    );
    await query(
      env,
      "insert into conversations (business_id, customer_id, status, number_id, imported) " +
        "select $1::uuid, c.id, 'closed', $3::uuid, true from jsonb_to_recordset($2::jsonb) as t(phone text) " +
        "join customers c on c.business_id = $1::uuid and c.whatsapp_number = t.phone " +
        `on conflict (customer_id, coalesce(number_id, '${ZERO}'::uuid)) where imported do nothing`,
      [businessId, batch, numberId]
    );
  }

  let inserted = 0;
  for (let i = 0; i < rows.length; i += SLICE) {
    const slice = JSON.stringify(rows.slice(i, i + SLICE));
    const res = await query(
      env,
      "with ins as (insert into messages (business_id, conversation_id, sender, text, whatsapp_message_id, created_at, source) " +
        "select $1::uuid, cv.id, m.sender, m.text, m.wamid, to_timestamp(m.ts), 'history' " +
        "from jsonb_to_recordset($2::jsonb) as m(phone text, sender text, text text, wamid text, ts bigint) " +
        "join customers c on c.business_id = $1::uuid and c.whatsapp_number = m.phone " +
        `join conversations cv on cv.customer_id = c.id and cv.imported and coalesce(cv.number_id, '${ZERO}'::uuid) = coalesce($3::uuid, '${ZERO}'::uuid) ` +
        "on conflict do nothing returning 1) select count(*)::int as n from ins",
      [businessId, slice, numberId]
    );
    inserted += (res[0] && res[0].n) || 0;
  }

  // Fix up each touched imported chat: its last message and its first message time.
  for (let i = 0; i < phones.length; i += 1000) {
    const batch = JSON.stringify(phones.slice(i, i + 1000).map((phone) => ({ phone })));
    await query(
      env,
      "update conversations cv set last_message_at = a.last_at, last_message_preview = a.preview, created_at = least(cv.created_at, a.first_at) from (" +
        "select m.conversation_id, max(m.created_at) as last_at, min(m.created_at) as first_at, " +
        "(array_agg(left(m.text, 200) order by m.created_at desc))[1] as preview " +
        "from messages m join conversations x on x.id = m.conversation_id " +
        "join customers c on c.id = x.customer_id and c.business_id = $1::uuid " +
        "join jsonb_to_recordset($2::jsonb) as t(phone text) on t.phone = c.whatsapp_number " +
        `where x.business_id = $1::uuid and x.imported and coalesce(x.number_id, '${ZERO}'::uuid) = coalesce($3::uuid, '${ZERO}'::uuid) ` +
        "group by m.conversation_id) a where cv.id = a.conversation_id",
      [businessId, batch, numberId]
    );
  }
  return inserted;
}

async function setHistory(env, account, { status, progress = null, threads = 0, messages = 0 }) {
  try {
    await query(
      env,
      "update whatsapp_numbers set history_status = $2, history_progress = greatest(coalesce(history_progress, 0), coalesce($3::int, 0)), " +
        "history_threads = history_threads + $4::int, history_messages = history_messages + $5::int, history_updated_at = now() " +
        "where phone_number_id = $1 and business_id = $6::uuid",
      [account.phone_number_id, status, progress, threads, messages, account.business_id]
    );
  } catch (err) {
    console.error("history status not saved (D6 to D8 SQL run?):", msgOf(err));
  }
}

// ------------------------------------------------------- contacts, lifecycle

// Fills in a customer's name from the owner's phone contacts, only where BizMate has none.
// No customer is created from a contact: nobody has written in, and no consent exists.
async function handleContactSync(env, account, value) {
  const items = [];
  for (const s of value.state_sync || []) {
    if (!s || s.type !== "contact" || s.action !== "add" || !s.contact) continue;
    const phone = normalizePhone(s.contact.phone_number);
    const name = String(s.contact.full_name || s.contact.first_name || "").trim().slice(0, 120);
    if (phone && name) items.push({ phone, name });
  }
  for (let i = 0; i < items.length; i += 500) {
    await query(
      env,
      "update customers c set name = x.name from jsonb_to_recordset($2::jsonb) as x(phone text, name text) " +
        "where c.business_id = $1::uuid and c.whatsapp_number = x.phone and (c.name is null or c.name = '')",
      [account.business_id, JSON.stringify(items.slice(i, i + 500))]
    );
  }
}

// The business disconnected from the Business platform, or Meta offboarded the account.
// The rows stay (status only), so connecting again with Facebook just refreshes them.
async function handleAccountUpdate(env, entry, value) {
  const event = String(value.event || "");
  const wabaId = String((value.waba_info && value.waba_info.waba_id) || (entry && entry.id) || "");
  if (!/^\d{5,32}$/.test(wabaId)) return;
  const off = event === "PARTNER_REMOVED" || event === "ACCOUNT_OFFBOARDED" || event === "ACCOUNT_DISCONNECTED";
  const back = event === "ACCOUNT_RECONNECTED";
  if (!off && !back) return;

  const status = off ? "disconnected" : "connected";
  const rows = await query(
    env,
    "update whatsapp_numbers set status = $2 where waba_id = $1 and connection = 'embedded' and status <> $2 returning business_id, phone_number_id",
    [wabaId, status]
  );
  for (const r of rows) {
    try {
      await query(env, "update whatsapp_accounts set status = $3 where business_id = $1::uuid and phone_number_id = $2", [r.business_id, r.phone_number_id, status]);
    } catch (err) {
      console.error("account status not updated:", msgOf(err));
    }
    if (off) {
      await pushToBusiness(env, r.business_id, { body: "WhatsApp was disconnected from BizMate. Open the WhatsApp page to connect it again." }); // never throws
    }
  }
}
