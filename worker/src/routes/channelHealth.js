import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { buildChannelHealth } from "../lib/channelHealth.js";

// GET /api/channels/health   (owner and manager, read only)
// One health row per channel the business has set up. Agents get 403. Makes at most 2 Telegram
// calls and no Meta call (WhatsApp rows are the stored D4 checks).
export async function channelHealth(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  return json(await buildChannelHealth(env, m.businessId, new URL(request.url).origin));
}
