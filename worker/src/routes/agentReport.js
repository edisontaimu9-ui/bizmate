import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { buildAgentReport, RANGES } from "../lib/agentReport.js";
import { isKnownChannel } from "../lib/channels/index.js";
import { channelsInUse } from "../lib/channelAccess.js";

// GET /api/reports/agents?days=7|30|90&channel=whatsapp|web|telegram   (owner and manager, read-only)
// Response time and chats handled per person and per day, from message timestamps.
// channel (E11c, optional) limits it to chats of one channel; an unknown name is a 422.
// available_channels lists the channels the business uses, so the page can show a filter.
// Agents get 403: the default of requireMember keeps it closed on purpose.
export async function agentReport(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  await assertFeature(env, m.businessId, "advanced");
  const params = new URL(request.url).searchParams;
  const raw = params.get("days");
  const days = raw === null || raw === "" ? 30 : Number(raw);
  if (!RANGES.includes(days)) throw new HttpError("days must be 7, 30 or 90", 422);
  const ch = params.get("channel");
  const channel = ch === null || ch === "" || ch === "all" ? null : ch;
  if (channel !== null && !isKnownChannel(channel)) throw new HttpError("channel must be whatsapp, web or telegram", 422);
  const [report, available] = await Promise.all([buildAgentReport(env, m.businessId, days, Date.now(), channel), channelsInUse(env, m.businessId)]);
  return json({ ...report, available_channels: available });
}
