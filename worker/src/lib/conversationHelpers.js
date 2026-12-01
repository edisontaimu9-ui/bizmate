import { selectOne, selectMany, insertOne } from "./db.js";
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
export async function findOrCreateActiveConversation(env, businessId, customerId) {
  const latest = await latestConversation(env, businessId, customerId);
  if (latest && latest.status !== "closed") return latest;

  try {
    return await insertOne(env, "conversations", {
      business_id: businessId,
      customer_id: customerId,
      status: "assistant",
    });
  } catch (err) {
    const raced = await latestConversation(env, businessId, customerId);
    if (raced && raced.status !== "closed") return raced;
    throw err;
  }
}
