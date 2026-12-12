import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectMany, selectOne, insertOne, updateOne, deleteOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";

const MAX_FLOWS = 20;
const MAX_STEPS = 15;
const MAX_QUESTION = 400;
const MAX_CHOICES = 9;
const MAX_CHOICE_LEN = 60;
const MAX_COMPLETION = 600;

function cleanKeywords(v) {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : null;
  if (!list) throw new HttpError("trigger_keywords must be a list", 422);
  const out = [...new Set(list.map((k) => String(k).trim().toLowerCase()).filter(Boolean))];
  if (!out.length) throw new HttpError("Add at least one trigger keyword", 422);
  if (out.length > 20 || out.some((k) => k.length > 60)) throw new HttpError("Up to 20 keywords, 60 characters each", 422);
  return out;
}

// target: -1 ends the flow, otherwise a valid step index.
function cleanTarget(v, count, what) {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < -1 || n >= count) throw new HttpError(`${what} points to a step that does not exist`, 422);
  return n;
}

export function cleanSteps(v) {
  if (!Array.isArray(v) || !v.length) throw new HttpError("Add at least one step", 422);
  if (v.length > MAX_STEPS) throw new HttpError(`At most ${MAX_STEPS} steps`, 422);
  return v.map((s, i) => {
    const n = i + 1;
    const question = String(s?.question ?? "").trim();
    if (!question || question.length > MAX_QUESTION) throw new HttpError(`Step ${n}: question is required (max ${MAX_QUESTION} characters)`, 422);
    const type = s?.type;
    if (!["text", "number", "choice"].includes(type)) throw new HttpError(`Step ${n}: type must be text, number or choice`, 422);
    const label = String(s?.label ?? "").trim().slice(0, 40);
    const step = { question, type, label };
    if (type === "choice") {
      const choices = (Array.isArray(s.choices) ? s.choices : []).map((c) => String(c).trim()).filter(Boolean);
      if (choices.length < 2 || choices.length > MAX_CHOICES) throw new HttpError(`Step ${n}: give 2 to ${MAX_CHOICES} choices`, 422);
      if (choices.some((c) => c.length > MAX_CHOICE_LEN)) throw new HttpError(`Step ${n}: choices can be at most ${MAX_CHOICE_LEN} characters`, 422);
      step.choices = choices;
      step.scores = {};
      for (const [k, pts] of Object.entries(s.scores || {})) {
        const ci = Number(k), n = Number(pts);
        if (!Number.isInteger(ci) || ci < 0 || ci >= choices.length || !n) continue;
        if (!Number.isInteger(n) || n < -100 || n > 100) throw new HttpError(`Step ${n}: points must be a whole number from -100 to 100`, 422);
        step.scores[String(ci)] = n;
      }
      step.next = {};
      for (const [k, t] of Object.entries(s.next || {})) {
        const ci = Number(k);
        if (!Number.isInteger(ci) || ci < 0 || ci >= choices.length) continue;
        const target = cleanTarget(t, v.length, `Step ${n}`);
        if (target != null) step.next[String(ci)] = target;
      }
    } else {
      const g = cleanTarget(s.goto, v.length, `Step ${n}`);
      if (g != null) step.goto = g;
      if (type === "number" && s.score_min != null && s.score_min !== "" && s.score_points) {
        const min = Number(s.score_min), pts = Number(s.score_points);
        if (!Number.isFinite(min) || !Number.isInteger(pts) || pts < -100 || pts > 100) throw new HttpError(`Step ${n}: check the minimum and points`, 422);
        step.score_min = min;
        step.score_points = pts;
      }
    }
    return step;
  });
}

function validate(body, partial) {
  const data = {};
  if (!partial || "name" in body) {
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 80) throw new HttpError("Name is required (max 80 characters)", 422);
    data.name = name;
  }
  if (!partial || "trigger_keywords" in body) data.trigger_keywords = cleanKeywords(body.trigger_keywords);
  if (!partial || "steps" in body) data.steps = JSON.stringify(cleanSteps(body.steps));
  if ("completion_message" in body) {
    const m = String(body.completion_message ?? "").trim();
    if (!m || m.length > MAX_COMPLETION) throw new HttpError(`Completion message is required (max ${MAX_COMPLETION} characters)`, 422);
    data.completion_message = m;
  }
  if ("hot_threshold" in body) {
    const t = Number(body.hot_threshold);
    if (!Number.isInteger(t) || t < 0 || t > 1000) throw new HttpError("Hot lead score must be a whole number from 0 to 1000 (0 turns scoring off)", 422);
    data.hot_threshold = t;
  }
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") throw new HttpError("enabled must be true or false", 422);
    data.enabled = body.enabled;
  }
  return data;
}

export async function listFlows(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  return json(await selectMany(env, "flows", { business_id: businessId }, { order: "created_at.desc" }));
}

export async function createFlow(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "automations");
  const body = await request.json().catch(() => ({}));
  const data = validate(body, false);
  const existing = await selectMany(env, "flows", { business_id: businessId });
  if (existing.length >= MAX_FLOWS) throw new HttpError(`At most ${MAX_FLOWS} flows`, 422);
  return json(await insertOne(env, "flows", { business_id: businessId, ...data }), 201);
}

export async function updateFlow(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const existing = await selectOne(env, "flows", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Flow not found", 404);
  const body = await request.json().catch(() => ({}));
  const data = validate(body, true);
  if (!(Object.keys(data).length === 1 && data.enabled === false)) await assertFeature(env, businessId, "automations"); // switching off is always allowed
  return json(await updateOne(env, "flows", { id: params.id, business_id: businessId }, { ...data, updated_at: new Date().toISOString() }));
}

export async function deleteFlow(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const existing = await selectOne(env, "flows", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Flow not found", 404);
  await deleteOne(env, "flows", { id: params.id, business_id: businessId });
  return json({ deleted: true });
}
