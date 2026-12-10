import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { listOpenGaps, answerGap, dismissGap } from "../lib/knowledgeGaps.js";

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
