import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { recordActivity } from "../lib/activity.js";
import { apiAllowed, listKeys, createKey, revokeKey, requireApiKey } from "../lib/apiKeys.js";
import { listApiLog } from "../lib/apiLog.js";
import { selectOne } from "../lib/db.js";

async function owner(request, env) {
  const { uid } = await requireAuth(request, env);
  return { uid, businessId: await requireBusiness(env, uid, { roles: OWNER }) };
}
const NO_STORE = { "Cache-Control": "no-store" };
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));

async function status(env, businessId) {
  try {
    return { enabled: await apiAllowed(env, businessId), keys: await listKeys(env, businessId) };
  } catch (err) {
    console.error("api keys list failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("The developer API is not set up yet", 503);
  }
}

// GET /api/developer/keys (owner)
export async function getKeys(request, env) {
  const { businessId } = await owner(request, env);
  return json(await status(env, businessId), 200, NO_STORE);
}

// POST /api/developer/keys { name, scopes? } -> the full key, once
export async function postKey(request, env) {
  const { uid, businessId } = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  const made = await createKey(env, businessId, uid, body);
  await recordActivity(env, businessId, uid, "api_key_created", { detail: { name: made.name, write: made.scopes.includes("write") } });
  return json({ created: made, ...(await status(env, businessId)) }, 201, NO_STORE);
}

// DELETE /api/developer/keys/:id
export async function deleteKey(request, env, params) {
  const { uid, businessId } = await owner(request, env);
  if (!isUuid(params.id)) throw new HttpError("Key not found", 404);
  await revokeKey(env, businessId, params.id);
  await recordActivity(env, businessId, uid, "api_key_revoked", {});
  return json(await status(env, businessId), 200, NO_STORE);
}

// GET /api/developer/keys/:id/log (owner): the last 100 calls of one key
export async function getKeyLog(request, env, params) {
  const { businessId } = await owner(request, env);
  try {
    return json({ log: await listApiLog(env, businessId, params.id) }, 200, NO_STORE);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error("api log list failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("The request log is not set up yet", 503);
  }
}

// GET /api/v1/ping: proves a key works. Same shape for every later v1 route: { data } or { error }.
export async function v1Ping(request, env) {
  const k = await requireApiKey(request, env, "read");
  const b = await selectOne(env, "businesses", { id: k.businessId });
  return json({ data: { ok: true, business: b ? b.name : null, scopes: k.scopes, version: "v1" } }, 200, NO_STORE);
}
