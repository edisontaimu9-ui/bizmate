import { planAllowsSql } from "./planFeatures.js";
import { query } from "./db.js";

// F10: availability follows stock (only for businesses that turned "Mark products unavailable at 0 stock"
// on). A product whose counted stock is 0 becomes unavailable; when it is restocked (or the owner stops
// counting it) it becomes available again, but ONLY if BizMate was the one that made it unavailable
// (auto_unavailable). A product the owner marked unavailable by hand is never switched back on.
// A product marked available by hand while its counted stock is 0 is switched off again: it cannot be sold.
// businessId = null runs for every business (the 5 minute tick). Never throws.
export async function syncStockStates(env, businessId = null) {
  const by = businessId ? " and p.business_id = $1::uuid" : "";
  const params = businessId ? [businessId] : [];
  let down = 0;
  let up = 0;
  try {
    down = (await query(
      env,
      "update products p set availability = 'unavailable', auto_unavailable = true, updated_at = now() from commerce_settings c " +
        "where c.business_id = p.business_id and c.enabled and c.stock_auto and " + planAllowsSql("p.business_id", "stock") + " and p.enabled and p.stock_qty = 0 and p.availability = 'available'" + by + " returning p.id",
      params
    )).length;
    up = (await query(
      env,
      "update products p set availability = 'available', auto_unavailable = false, updated_at = now() from commerce_settings c " +
        "where c.business_id = p.business_id and c.enabled and c.stock_auto and " + planAllowsSql("p.business_id", "stock") + " and p.auto_unavailable and p.availability = 'unavailable' and (p.stock_qty is null or p.stock_qty > 0)" + by + " returning p.id",
      params
    )).length;
  } catch (err) {
    console.error("stock sync failed", err instanceof Error ? err.message : String(err));
  }
  return { down, up };
}
