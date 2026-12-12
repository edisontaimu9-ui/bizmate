import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { recordActivity } from "../lib/activity.js";
import { businessFiles } from "../lib/businessExport.js";

// GET /api/business-export  (I5d): owner only, written to the activity log.
export async function exportBusiness(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const files = await businessFiles(env, businessId);
  await recordActivity(env, businessId, uid, "business_exported", {});
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" });
  return json({ files, filename: `bizmate-data-${day}.zip` }, 200, { "Cache-Control": "no-store" });
}
