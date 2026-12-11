import { query, selectOne } from "./db.js";

// F10: "tell me when it is back". A customer asks on the product page of a sold out product; they get
// one message when it can be bought again (lib/stockSweep.js sends it). Once only: a finished
// subscription never repeats, a new one needs a new request.
export const MAX_WAITING = 10;

const isSoldOut = (p) => p.availability !== "available" || (p.stock_qty != null && Number(p.stock_qty) <= 0);

export async function subscribeBackInStock(env, businessId, conversation, productId) {
  const cust = conversation.customer_id ? await selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId }) : null;
  if (!cust) return { reply: "Sorry, we could not save that. Reply MENU to keep browsing." };
  if (cust.opt_in_status === "opted_out") return { reply: "You asked us to stop messages, so we cannot send this. Reply START if you would like messages again." };
  const rows = await query(env, "select id, name, enabled, availability, stock_qty from products where id = $1::uuid and business_id = $2::uuid", [productId, businessId]);
  const p = rows[0];
  if (!p || !p.enabled) return { reply: "That item is no longer available. Reply MENU to see what we have." };
  if (!isSoldOut(p)) return { reply: `${p.name} is available now. Reply MENU to see it and order.` };
  const waiting = await query(env, "select count(*)::int as n from stock_subscriptions where customer_id = $1::uuid and notified_at is null", [cust.id]);
  if (Number(waiting[0].n) >= MAX_WAITING) return { reply: `You are already waiting for ${MAX_WAITING} products. We will message you as they come back.` };
  const made = await query(
    env,
    "insert into stock_subscriptions (business_id, product_id, customer_id, conversation_id) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid) on conflict (product_id, customer_id) where notified_at is null do nothing returning id",
    [businessId, p.id, cust.id, conversation.id]
  );
  if (!made[0]) return { reply: `You are already on the list for ${p.name}. We will message you here when it is back.` };
  return { reply: `Done. We will message you here, once, when ${p.name} is back in stock. Reply MENU to keep browsing.` };
}
