import { planAllowsSql } from "./planFeatures.js";
import { query, selectOne } from "./db.js";
import { pushToBusiness } from "./webpush.js";
import { syncStockStates } from "./stockSync.js";
import { deliverText } from "./followups.js";

// F10, run from the 5 minute tick (lib/drip.js) when the send budget was not fully used. Three jobs:
//  1. availability follows stock (lib/stockSync.js, also run right after an order or an edit),
//  2. low stock and sold out alerts to the owner and managers (a push, once per drop),
//  3. back in stock messages to customers who asked (once each).
// Everything is claimed before it is sent, so nothing is sent twice. Never throws.

export const STOCK_NOTIFY_PER_TICK = 2;

// Alert level of a product: 0 fine, 1 at or under the low stock number, 2 sold out (counted stock 0).
// A push goes out only when the level goes UP; it resets when stock is back above the number.
const ALERT_SQL =
  "with cand as (select p.id, p.business_id, p.stock_alert as old, " +
  "case when p.stock_qty = 0 then 2 when p.stock_qty <= c.low_stock_threshold then 1 else 0 end as level " +
  "from products p join commerce_settings c on c.business_id = p.business_id and c.enabled and c.low_stock_threshold > 0 and " + planAllowsSql("p.business_id", "stock") + " " +
  "where p.enabled and p.stock_qty is not null and p.stock_alert <> case when p.stock_qty = 0 then 2 when p.stock_qty <= c.low_stock_threshold then 1 else 0 end " +
  "order by p.updated_at limit 40 for update of p skip locked), " +
  "upd as (update products p set stock_alert = cand.level from cand where p.id = cand.id returning p.id) " +
  "select cand.business_id, cand.old, cand.level, p.name, p.stock_qty from cand join products p on p.id = cand.id order by cand.business_id, p.name";

// The push text: low products with what is left, then the sold out ones. At most 5 of each, then "and N more".
export function alertText(low, out) {
  const parts = [];
  if (low.length) parts.push("Low stock: " + low.slice(0, 5).map((r) => `${r.name} (${r.stock_qty} left)`).join(", ") + (low.length > 5 ? ` and ${low.length - 5} more` : ""));
  if (out.length) parts.push("Sold out: " + out.slice(0, 5).map((r) => r.name).join(", ") + (out.length > 5 ? ` and ${out.length - 5} more` : ""));
  return parts.join(". ").slice(0, 200);
}

async function sendAlerts(env) {
  let rows;
  try {
    rows = await query(env, ALERT_SQL);
  } catch (err) {
    console.error("stock alerts failed", err instanceof Error ? err.message : String(err));
    return 0;
  }
  const byBiz = new Map();
  for (const r of rows) {
    if (Number(r.level) <= Number(r.old)) continue; // it went back up: reset only, nothing to say
    const e = byBiz.get(r.business_id) || { low: [], out: [] };
    (Number(r.level) === 2 ? e.out : e.low).push(r);
    byBiz.set(r.business_id, e);
  }
  for (const [businessId, e] of byBiz) {
    await pushToBusiness(env, businessId, { body: alertText(e.low, e.out), url: "/pages/products.html", tag: "low-stock" });
  }
  return byBiz.size;
}

const BACK_CLAIM =
  "update stock_subscriptions s set notified_at = now() where s.id in (" +
  "select s2.id from stock_subscriptions s2 join products p on p.id = s2.product_id " +
  "join commerce_settings c on c.business_id = s2.business_id and c.enabled and c.stock_notify and " + planAllowsSql("s2.business_id", "stock") + " " +
  "where s2.notified_at is null and s2.created_at > now() - interval '90 days' " +
  "and p.enabled and p.availability = 'available' and p.price > 0 and (p.stock_qty is null or p.stock_qty > 0) " +
  "order by s2.created_at limit $1::int for update of s2 skip locked) returning s.id, s.business_id, s.product_id, s.customer_id, s.conversation_id";

async function sendBackInStock(env, row, cache) {
  let cfg = cache.get(row.business_id);
  if (!cfg) { cfg = (await selectOne(env, "commerce_settings", { business_id: row.business_id })) || {}; cache.set(row.business_id, cfg); }
  const cust = await selectOne(env, "customers", { id: row.customer_id, business_id: row.business_id });
  const prod = await selectOne(env, "products", { id: row.product_id, business_id: row.business_id });
  let conv = row.conversation_id ? await selectOne(env, "conversations", { id: row.conversation_id, business_id: row.business_id }) : null;
  if (!conv && cust) conv = (await query(env, "select * from conversations where business_id = $1::uuid and customer_id = $2::uuid order by last_message_at desc nulls last limit 1", [row.business_id, cust.id]))[0] || null;
  if (!cust || !prod) return;
  const first = String(cust.name || "").trim().split(/\s+/)[0];
  const text = `Good news${first ? ", " + first : ""}! ${prod.name} is back in stock. Reply MENU to see it${cfg.chat_orders && cfg.browse_enabled ? " and order it here" : ""}.`;
  // The customer asked for this message, so it needs no marketing opt in (optIn "requested"); someone who asked us to stop is never messaged.
  const r = await deliverText(env, row.business_id, conv, cust, text, { template: String(cfg.followup_template || ""), optIn: "requested" });
  await query(env, "update stock_subscriptions set result = $2::text where id = $1::uuid", [row.id, (r.told ? "sent: " : "not sent: ") + r.detail]);
}

export async function runStockSweep(env, limit = STOCK_NOTIFY_PER_TICK) {
  const out = { flips: 0, alerts: 0, back: 0 };
  try {
    const f = await syncStockStates(env);
    out.flips = f.down + f.up;
    out.alerts = await sendAlerts(env);
    let rows = [];
    try {
      rows = await query(env, BACK_CLAIM, [Math.max(1, Math.floor(limit))]);
    } catch (err) {
      console.error("back in stock claim failed", err instanceof Error ? err.message : String(err));
    }
    const cache = new Map();
    for (const r of rows) {
      out.back++;
      try { await sendBackInStock(env, r, cache); } catch (err) { console.error("back in stock failed", err instanceof Error ? err.message : String(err)); }
    }
  } catch (err) {
    console.error("stock sweep failed", err instanceof Error ? err.message : String(err));
  }
  return out;
}
