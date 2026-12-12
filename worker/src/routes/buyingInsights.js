import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { loadCommerce } from "../lib/orderStore.js";
import { buildBuyingInsights, BUYING_RANGES } from "../lib/buyingInsights.js";

// F11: GET /api/reports/buying?days=30|90|365&currency=MWK   (owner and manager, read only)
// Agents get 403. With orders turned off the answer is { enabled: false } and nothing else.
export async function buyingInsights(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  await assertFeature(env, m.businessId, "advanced");
  const url = new URL(request.url);
  const raw = url.searchParams.get("days");
  const days = raw === null || raw === "" ? 90 : Number(raw);
  if (!BUYING_RANGES.includes(days)) throw new HttpError("days must be 30, 90 or 365", 422);
  const currency = String(url.searchParams.get("currency") || "").trim().toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw new HttpError("currency must be a 3 letter code such as MWK", 422);
  const settings = await loadCommerce(env, m.businessId).catch(() => null);
  if (!settings || !settings.enabled) return json({ enabled: false });
  return json({ ...(await buildBuyingInsights(env, m.businessId, days, currency)), history_recs: !!settings.history_recs });
}
