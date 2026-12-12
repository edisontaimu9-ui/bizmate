import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectMany, selectOne, insertOne, updateOne, deleteOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";

const MAX_KEYWORDS = 20;
const MAX_KEYWORD_LEN = 60;
const MAX_REPLY = 1000;
const MAX_RULES = 100;

function cleanKeywords(v) {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : null;
  if (!list) throw new HttpError("keywords must be a list", 422);
  const out = [...new Set(list.map((k) => String(k).trim().toLowerCase()).filter(Boolean))];
  if (!out.length) throw new HttpError("Add at least one keyword", 422);
  if (out.length > MAX_KEYWORDS) throw new HttpError(`At most ${MAX_KEYWORDS} keywords per rule`, 422);
  if (out.some((k) => k.length > MAX_KEYWORD_LEN)) throw new HttpError(`Keywords can be at most ${MAX_KEYWORD_LEN} characters`, 422);
  return out;
}

function validate(body, partial) {
  const data = {};
  if (!partial || "keywords" in body) data.keywords = cleanKeywords(body.keywords);
  if (!partial || "reply" in body) {
    if (typeof body.reply !== "string" || !body.reply.trim()) throw new HttpError("Reply is required", 422);
    if (body.reply.length > MAX_REPLY) throw new HttpError(`Reply can be at most ${MAX_REPLY} characters`, 422);
    data.reply = body.reply.trim();
  }
  if ("match_type" in body) {
    if (!["exact", "contains"].includes(body.match_type)) throw new HttpError("match_type must be 'exact' or 'contains'", 422);
    data.match_type = body.match_type;
  }
  for (const k of ["handoff", "enabled"]) {
    if (k in body) {
      if (typeof body[k] !== "boolean") throw new HttpError(`${k} must be true or false`, 422);
      data[k] = body[k];
    }
  }
  return data;
}

// GET /api/keyword-rules
export async function listKeywordRules(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  return json(await selectMany(env, "keyword_rules", { business_id: businessId }, { order: "created_at.desc" }));
}

// POST /api/keyword-rules { keywords, reply, match_type?, handoff? }
export async function createKeywordRule(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "automations");
  const body = await request.json().catch(() => ({}));
  const data = validate(body, false);
  const existing = await selectMany(env, "keyword_rules", { business_id: businessId });
  if (existing.length >= MAX_RULES) throw new HttpError(`At most ${MAX_RULES} rules`, 422);
  return json(await insertOne(env, "keyword_rules", { business_id: businessId, ...data }), 201);
}

// PATCH /api/keyword-rules/:id
export async function updateKeywordRule(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const existing = await selectOne(env, "keyword_rules", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Rule not found", 404);
  const body = await request.json().catch(() => ({}));
  const data = validate(body, true);
  if (!(Object.keys(data).length === 1 && data.enabled === false)) await assertFeature(env, businessId, "automations"); // switching off is always allowed
  const updated = await updateOne(env, "keyword_rules", { id: params.id, business_id: businessId }, { ...data, updated_at: new Date().toISOString() });
  return json(updated);
}

// DELETE /api/keyword-rules/:id
export async function deleteKeywordRule(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const existing = await selectOne(env, "keyword_rules", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Rule not found", 404);
  await deleteOne(env, "keyword_rules", { id: params.id, business_id: businessId });
  return json({ deleted: true });
}
