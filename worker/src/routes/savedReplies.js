import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, ANY_ROLE } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { listSavedReplies, createSavedReply, updateSavedReply, deleteSavedReply } from "../lib/savedReplies.js";

async function who(request, env, roles) {
  const { uid } = await requireAuth(request, env);
  return requireBusiness(env, uid, roles ? { roles } : undefined);
}

// GET /api/saved-replies
export async function listSavedRepliesRoute(request, env) {
  return json(await listSavedReplies(env, await who(request, env, ANY_ROLE)));
}

// POST /api/saved-replies { title, body, channel? }   channel: whatsapp | web | telegram, empty = all
export async function createSavedReplyRoute(request, env) {
  const businessId = await who(request, env);
  const input = await request.json().catch(() => ({}));
  return json(await createSavedReply(env, businessId, input), 201);
}

// PATCH /api/saved-replies/:id { title?, body?, channel? }
export async function updateSavedReplyRoute(request, env, params) {
  const businessId = await who(request, env);
  const input = await request.json().catch(() => ({}));
  return json(await updateSavedReply(env, businessId, params.id, input));
}

// DELETE /api/saved-replies/:id
export async function deleteSavedReplyRoute(request, env, params) {
  return json(await deleteSavedReply(env, await who(request, env), params.id));
}
