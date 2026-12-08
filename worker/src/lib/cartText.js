import { query } from "./db.js";
import { isUuid } from "./orders.js";
import { money } from "./chatFormat.js";

// F2b: a customer can add items from the WhatsApp catalogue to a cart and send it. Meta delivers that
// as a message of type "order" with product_items [{ product_retailer_id, quantity, item_price, currency }].
// The retailer id is our product id (lib/catalogItems.js). This turns it into plain text so it lands in
// the chat like any message, for a person to confirm. Pure except for the name lookup.

const MAX_ITEMS = 40;

export function cartLines(order, names) {
  const items = Array.isArray(order && order.product_items) ? order.product_items.slice(0, MAX_ITEMS) : [];
  const lines = [];
  let total = 0;
  let currency = "";
  let priced = true;
  for (const it of items) {
    const qty = Math.max(1, Math.floor(Number(it && it.quantity)) || 1);
    const name = (names && names.get(String(it && it.product_retailer_id))) || "Item not in your product list";
    const price = Number(it && it.item_price);
    const cur = String((it && it.currency) || "").toUpperCase();
    if (Number.isFinite(price) && price > 0) {
      total += Math.round(price * 100) * qty;
      currency = currency || cur;
      lines.push(`- ${qty} x ${name} (${money(price, cur)} each)`);
    } else {
      priced = false;
      lines.push(`- ${qty} x ${name}`);
    }
  }
  return { lines, total: total / 100, currency, priced };
}

export function cartText(order, names) {
  const { lines, total, currency, priced } = cartLines(order, names);
  if (!lines.length) return "";
  const out = ["Order request from the catalogue:", ...lines];
  if (priced && total > 0) out.push(`Total: ${money(total, currency || "MWK")}`);
  const note = String((order && order.text) || "").replace(/\s+/g, " ").trim();
  if (note) out.push(`Note: ${note.slice(0, 300)}`);
  return out.join("\n").slice(0, 1500);
}

export async function productNames(env, businessId, order) {
  const ids = [...new Set((Array.isArray(order && order.product_items) ? order.product_items : []).map((i) => String(i && i.product_retailer_id)).filter(isUuid))].slice(0, MAX_ITEMS);
  const names = new Map();
  if (!ids.length) return names;
  const rows = await query(env, "select id, name from products where business_id = $1::uuid and id = any($2::uuid[])", [businessId, ids]);
  for (const r of rows) names.set(r.id, r.name);
  return names;
}

export const CART_REPLY = "Thanks! We got your order request. A team member will confirm it with you shortly.";
