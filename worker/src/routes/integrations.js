import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { integrationsOverview } from "../lib/integrations.js";

// GET /api/integrations  (I6): owner and manager. Read only, no secrets.
export async function getIntegrations(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, MANAGER_UP);
  return json(await integrationsOverview(env, businessId, role), 200, { "Cache-Control": "no-store" });
}
