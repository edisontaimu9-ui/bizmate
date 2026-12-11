import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { billingSummary } from "../lib/billing.js";

// G1: GET /api/billing   owner only. Current plan and status, the plans on offer, payment history.
export async function getBilling(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  try {
    return json(await billingSummary(env, businessId));
  } catch (err) {
    console.error("billing summary failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Billing is not set up yet", 503);
  }
}
