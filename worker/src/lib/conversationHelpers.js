import { emitEvent, customerData } from "./webhooks.js";
import { query, selectOne, selectMany, insertOne, updateOne } from "./db.js";
import { defaultNumberForBusiness } from "./numberLookup.js";
import { normalizePhone } from "./phone.js";
import { justCreated } from "./newCustomer.js";

// Both helpers are race-safe: if two deliveries for the same new customer
// arrive together, the unique constraint/index rejects the loser's insert,
// and the loser re-selects the winner's row instead of failing.

export async function findOrCreateCustomer(env, businessId, whatsappNumber, name) {
  const filters = { business_id: businessId, whatsapp_number: normalizePhone(whatsappNumber) || whatsappNumber };
  const existing = await selectOne(env, "customers", filters);
  if (existing) return existing;

  try {
    const made = await insertOne(env, "customers", { ...filters, name: name || null });
    justCreated.add(made); // K2
    await emitEvent(env, businessId, "customer.created", customerData(made, "chat")); // never throws
    return made;
  } catch (err) {
    const raced = await selectOne(env, "customers", filters);
    if (raced) return raced;
    throw err;
  }
}

// E1: a customer on a channel without phone numbers (web chat, Telegram, ...) is found through
// customer_identities (business, channel, external id). customers.whatsapp_number stays null for
// them. The identity row and the customer are created together; a racing delivery re-selects.
export async function findOrCreateCustomerByIdentity(env, businessId, channel, externalId, name) {
  const found = await customerByIdentity(env, businessId, channel, externalId);
  if (found) return found;

  const customer = await insertOne(env, "customers", { business_id: businessId, whatsapp_number: null, name: name || null });
  try {
    await insertOne(env, "customer_identities", {
      business_id: businessId,
      customer_id: customer.id,
      channel,
      external_id: externalId,
      display_name: name || null,
    });
    justCreated.add(customer); // K2
    await emitEvent(env, businessId, "customer.created", customerData(customer, "chat")); // never throws
    return customer;
  } catch (err) {
    // Lost the race: another delivery created this identity first. Drop our empty customer, use theirs.
    const raced = await customerByIdentity(env, businessId, channel, externalId);
    if (raced) {
      await query(env, "delete from customers where id = $1 and business_id = $2", [customer.id, businessId]).catch(() => {});
      return raced;
    }
    throw err;
  }
}

async function customerByIdentity(env, businessId, channel, externalId) {
  const ident = await selectOne(env, "customer_identities", { business_id: businessId, channel, external_id: externalId });
  if (!ident) return null;
  return selectOne(env, "customers", { id: ident.customer_id, business_id: businessId });
}

// A chat on a non-WhatsApp channel: reuse the customer's latest open chat on that channel, else
// start one. No number is involved (number_id stays null).
async function channelConversation(env, businessId, customerId, channel, externalId) {
  // E5: one chat per channel address (a merged person can have several Telegram or web identities).
  const rows = await selectMany(
    env,
    "conversations",
    { business_id: businessId, customer_id: customerId, channel, external_id: externalId },
    { order: "created_at.desc", limit: 1 }
  );
  if (rows[0] && rows[0].status !== "closed") return rows[0];
  try {
    return await insertOne(env, "conversations", {
      business_id: businessId,
      customer_id: customerId,
      status: "assistant",
      channel,
      external_id: externalId,
    });
  } catch (err) {
    const raced = await selectMany(
      env,
      "conversations",
      { business_id: businessId, customer_id: customerId, channel, external_id: externalId },
      { order: "created_at.desc", limit: 1 }
    );
    if (raced[0] && raced[0].status !== "closed") return raced[0];
    throw err;
  }
}

// E5: a merged customer can have chats on several channels. WhatsApp only ever continues a
// WhatsApp chat. (A row without a channel is a WhatsApp chat from before E1.)
async function latestConversation(env, businessId, customerId) {
  try {
    const rows = await query(
      env,
      "select * from conversations where business_id = $1 and customer_id = $2 and coalesce(channel, 'whatsapp') = 'whatsapp' order by created_at desc limit 1",
      [businessId, customerId]
    );
    return rows[0] || null;
  } catch (err) {
    // No channel column (E1 SQL not run): every chat is a WhatsApp chat.
    const recent = await selectMany(env, "conversations", { business_id: businessId, customer_id: customerId }, { order: "created_at.desc", limit: 1 });
    return recent[0] || null;
  }
}

// Reuses the customer's most recent conversation unless it's closed, in
// which case a fresh one starts. Keeps a customer from accumulating a new
// conversation row per message while still letting "closed" mean closed.
// A partial unique index allows only one non-closed conversation per customer.
//
// D1c: numberId (whatsapp_numbers.id of the number the message arrived on) is stored as
// conversations.number_id, and an existing open chat follows the number the customer last
// wrote to, so replies leave from the right number. Without the column (SQL not run) or
// without a numberId nothing changes.
export async function findOrCreateActiveConversation(env, businessId, customerId, numberId = null, via = null) {
  // E1: any channel other than WhatsApp has its own small path. WhatsApp (via null) is unchanged.
  if (via && via.channel && via.channel !== "whatsapp") {
    return channelConversation(env, businessId, customerId, via.channel, via.externalId);
  }
  // D2b: with a number, the same customer gets one open chat PER number. Returns null when
  // this path does not apply (no number, column missing, no open chat yet), and the
  // original single-chat path below then runs unchanged.
  if (numberId) {
    const perNumber = await perNumberConversation(env, businessId, customerId, numberId);
    if (perNumber) return perNumber;
  }
  return legacyActiveConversation(env, businessId, customerId, numberId);
}

function msgOf(err) {
  return err instanceof Error ? err.message : String(err);
}

// A chat with a null number_id belongs to the business default number.
async function chatOnNumber(env, businessId, rows, numberId) {
  const exact = rows.find((r) => r.number_id === numberId);
  if (exact) return exact;
  const nulls = rows.filter((r) => !r.number_id);
  if (!nulls.length) return null;
  let def = null;
  try {
    def = await defaultNumberForBusiness(env, businessId);
  } catch (err) {
    console.error("default number read failed (chat match):", msgOf(err));
  }
  return def && def.id && def.id === numberId ? nulls[0] : null;
}

async function openChats(env, businessId, customerId) {
  try {
    return await query(
      env,
      "select * from conversations where business_id = $1 and customer_id = $2 and status <> 'closed' order by created_at desc",
      [businessId, customerId]
    ).then((rows) => rows.filter((r) => (r.channel || "whatsapp") === "whatsapp")); // E5: WhatsApp chats only
  } catch (err) {
    console.error("open chats read failed (D2b):", msgOf(err));
    return [];
  }
}

async function perNumberConversation(env, businessId, customerId, numberId) {
  const open = await openChats(env, businessId, customerId);
  if (!open.length || !("number_id" in open[0])) return null; // nothing open, or no column: legacy path
  const match = await chatOnNumber(env, businessId, open, numberId);
  if (match) return match;

  // Open chats exist, but only on other numbers: start a separate chat on this one.
  try {
    return await insertOne(env, "conversations", {
      business_id: businessId,
      customer_id: customerId,
      status: "assistant",
      number_id: numberId,
    });
  } catch (err) {
    const raced = await chatOnNumber(env, businessId, await openChats(env, businessId, customerId), numberId);
    if (raced) return raced;
    // The old one-open-chat-per-customer index is still there (SQL not run yet): keep the old
    // behaviour, the open chat follows the number the customer wrote to.
    if (/conversations_one_open_per_customer/.test(msgOf(err))) {
      console.error("D2b index not applied, chat follows the number:", msgOf(err));
      return followNumber(env, open[0], numberId);
    }
    throw err;
  }
}

async function legacyActiveConversation(env, businessId, customerId, numberId = null) {
  const latest = await latestConversation(env, businessId, customerId);
  if (latest && latest.status !== "closed") return numberId ? followNumber(env, latest, numberId) : latest;

  try {
    const base = { business_id: businessId, customer_id: customerId, status: "assistant" };
    if (numberId) {
      try {
        return await insertOne(env, "conversations", { ...base, number_id: numberId });
      } catch (err) {
        // Column missing or the number row just went away: start the chat without it.
        if (!/number_id/.test(msgOf(err))) throw err;
        console.error("conversation number_id not stored:", msgOf(err));
      }
    }
    return await insertOne(env, "conversations", base);
  } catch (err) {
    const raced = await latestConversation(env, businessId, customerId);
    if (raced && raced.status !== "closed") return raced;
    throw err;
  }
}

// An open chat whose last inbound came on another number now belongs to that number.
// "number_id" in the row means the column exists, so no failing update is tried without it.
async function followNumber(env, conversation, numberId) {
  if (!("number_id" in conversation) || conversation.number_id === numberId) return conversation;
  try {
    await updateOne(env, "conversations", { id: conversation.id }, { number_id: numberId });
    return { ...conversation, number_id: numberId };
  } catch (err) {
    console.error("conversation number_id not updated:", err instanceof Error ? err.message : String(err));
    return conversation;
  }
}
