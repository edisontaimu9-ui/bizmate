import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { listOpenGaps, answerGap, dismissGap } from "../lib/knowledgeGaps.js";
import { gapsCsv } from "../lib/gapExport.js";
import { recordActivity } from "../lib/activity.js";

async function businessOf(request, env) {
  const { uid } = await requireAuth(request, env);
  return requireBusiness(env, uid);
}

// GET /api/knowledge/gaps -> [{ id, question, times, conversation_id, first_asked_at, last_asked_at }]
export async function listGaps(request, env) {
  const businessId = await businessOf(request, env);
  return json(await listOpenGaps(env, businessId));
}

// POST /api/knowledge/gaps/:id/faq { answer, question? } -> the new FAQ; the question is then closed.
export async function gapToFaq(request, env, params) {
  const businessId = await businessOf(request, env);
  const body = await request.json().catch(() => ({}));
  const item = await answerGap(env, businessId, params.id, { question: body.question, answer: body.answer });
  return json(item, 201);
}

// POST /api/knowledge/gaps/:id/dismiss
export async function gapDismiss(request, env, params) {
  const businessId = await businessOf(request, env);
  return json(await dismissGap(env, businessId, params.id));
}

// GET /api/knowledge/gaps/export (J12): owner and manager only (requireBusiness), written to the activity log.
export async function exportGaps(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const out = await gapsCsv(env, businessId);
  await recordActivity(env, businessId, uid, "gaps_exported", { detail: { count: out.count } });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" });
  return json({ ...out, filename: `bizmate-unanswered-questions-${day}.csv` }, 200, { "Cache-Control": "no-store" });
}
