import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { buildPaymentReport } from "../lib/paymentReport.js";
import { RANGES } from "../lib/agentReport.js";

// GET /api/reports/payments?days=7|30|90   (owner and manager, read-only)
// The business's own customer payments only. BizMate subscription payments are never read.
export async function paymentReport(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  await assertFeature(env, m.businessId, "advanced");
  const raw = new URL(request.url).searchParams.get("days");
  const days = raw === null || raw === "" ? 30 : Number(raw);
  if (!RANGES.includes(days)) throw new HttpError("days must be 7, 30 or 90", 422);
  return json(await buildPaymentReport(env, m.businessId, days));
}
