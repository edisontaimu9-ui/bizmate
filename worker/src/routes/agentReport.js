import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { buildAgentReport, RANGES } from "../lib/agentReport.js";

// GET /api/reports/agents?days=7|30|90   (owner and manager, read-only)
// Response time and chats handled per person and per day, from message timestamps.
// Agents get 403: the default of requireMember keeps it closed on purpose.
export async function agentReport(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  const raw = new URL(request.url).searchParams.get("days");
  const days = raw === null || raw === "" ? 30 : Number(raw);
  if (!RANGES.includes(days)) throw new HttpError("days must be 7, 30 or 90", 422);
  return json(await buildAgentReport(env, m.businessId, days));
}
