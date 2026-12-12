import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { RANGES } from "../lib/agentReport.js";
import { loadCommerce } from "../lib/orderStore.js";
import { buildSalesReport, salesOrderRows } from "../lib/salesReport.js";

// F9: GET /api/reports/sales?days=7|30|90&currency=MWK   (owner and manager, read only)
//     GET /api/reports/sales/orders?days=..&currency=..   every order of the range, for the orders CSV
// Agents get 403. With orders turned off the answer is { enabled: false } and nothing else.
async function gate(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  await assertFeature(env, m.businessId, "sales");
  const url = new URL(request.url);
  const raw = url.searchParams.get("days");
  const days = raw === null || raw === "" ? 30 : Number(raw);
  if (!RANGES.includes(days)) throw new HttpError("days must be 7, 30 or 90", 422);
  const currency = String(url.searchParams.get("currency") || "").trim().toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw new HttpError("currency must be a 3 letter code such as MWK", 422);
  const settings = await loadCommerce(env, m.businessId).catch(() => null);
  return { m, days, currency, on: !!(settings && settings.enabled) };
}

export async function salesReport(request, env) {
  const g = await gate(request, env);
  if (!g.on) return json({ enabled: false });
  return json(await buildSalesReport(env, g.m.businessId, g.days, g.currency));
}

export async function salesOrders(request, env) {
  const g = await gate(request, env);
  if (!g.on) return json({ enabled: false });
  const base = g.currency || (await buildSalesReport(env, g.m.businessId, g.days, "")).currency;
  return json({ enabled: true, ...(await salesOrderRows(env, g.m.businessId, g.days, base)) });
}
