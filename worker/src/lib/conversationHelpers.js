import { selectOne, selectMany, insertOne, updateOne } from "./db.js";
import { normalizePhone } from "./phone.js";

// Both helpers are race-safe: if two deliveries for the same new customer
// arrive together, the unique constraint/index rejects the loser's insert,
// and the loser re-selects the winner's row instead of failing.

export async function findOrCreateCustomer(env, businessId, whatsappNumber, name) {
  const filters = { business_id: businessId, whatsapp_number: normalizePhone(whatsappNumber) || whatsappNumber };
  const existing = await selectOne(env, "customers", filters);
  if (existing) return existing;

  try {
    return await insertOne(env, "customers", { ...filters, name: name || null });
  } catch (err) {
    const raced = await selectOne(env, "customers", filters);
    if (raced) return raced;
    throw err;
  }
}

async function latestConversation(env, businessId, customerId) {
  const recent = await selectMany(
    env,
    "conversations",
    { business_id: businessId, customer_id: customerId },
    { order: "created_at.desc", limit: 1 }
  );
  return recent[0] || null;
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
export async function findOrCreateActiveConversation(env, businessId, customerId, numberId = null) {
  const latest = await latestConversation(env, businessId, customerId);
  if (latest && latest.status !== "closed") return numberId ? followNumber(env, latest, numberId) : latest;

  try {
    const base = { business_id: businessId, customer_id: customerId, status: "assistant" };
    if (numberId) {
      try {
        return await insertOne(env, "conversations", { ...base, number_id: numberId });
      } catch (err) {
        // Column missing or the number row just went away: start the chat without it.
        if (!/number_id/.test(err instanceof Error ? err.message : String(err))) throw err;
        console.error("conversation number_id not stored:", err instanceof Error ? err.message : String(err));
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
