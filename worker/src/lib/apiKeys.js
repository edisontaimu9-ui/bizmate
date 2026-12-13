import { query } from "./db.js";
import { HttpError } from "./http.js";
import { planFor } from "./planLimits.js";
import { enforceRateLimit } from "./rateLimit.js";

// I1: API keys for the public API (/api/v1). A key belongs to one business, acts at owner level,
// is shown once on creation and stored only as a SHA-256 hash. The business always comes from the key.
const MAX_ACTIVE = 10;
const KEY_RE = /^bzk_[0-9a-f]{48}$/;
export const SCOPES = ["read", "write"];

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

// Strict: the API is off unless the plan says api: true (no fail open, unlike most plan flags).
export async function apiAllowed(env, businessId) {
  try {
    const plan = await planFor(env, businessId);
    return !!(plan && plan.features && plan.features.api === true);
  } catch { return false; }
}

const view = (r) => ({ id: r.id, name: r.name, prefix: r.key_prefix, scopes: r.scopes, sandbox: !!r.sandbox, last_used_at: r.last_used_at, created_at: r.created_at });

export function cleanName(v) {
  const n = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!n || n.length > 40) throw new HttpError("Give the key a name of 1 to 40 characters", 422);
  return n;
}
export function cleanScopes(v) {
  const list = Array.isArray(v) ? v.map(String) : ["read"];
  if (!list.length || list.some((x) => !SCOPES.includes(x))) throw new HttpError("Scopes can be read and write", 422);
  return [...new Set(list.includes("write") ? ["read", "write"] : ["read"])];
}

export async function listKeys(env, businessId) {
  const rows = await query(env, "select id, name, key_prefix, scopes, sandbox, last_used_at, created_at from api_keys where business_id = $1::uuid and revoked_at is null order by created_at desc", [businessId]);
  return rows.map(view);
}

export async function createKey(env, businessId, uid, { name, scopes, sandbox }) {
  if (!(await apiAllowed(env, businessId))) throw new HttpError("Your plan does not include the developer API. Open Plan and billing to choose a bigger plan.", 409);
  const n = cleanName(name);
  const sc = cleanScopes(scopes);
  const [{ c }] = await query(env, "select count(*)::int as c from api_keys where business_id = $1::uuid and revoked_at is null", [businessId]);
  if (c >= MAX_ACTIVE) throw new HttpError(`You can have ${MAX_ACTIVE} active keys. Revoke one first.`, 409);
  const key = "bzk_" + hex(crypto.getRandomValues(new Uint8Array(24)));
  const [row] = await query(env,
    "insert into api_keys (business_id, name, key_prefix, key_hash, scopes, created_by, sandbox) values ($1::uuid, $2, $3, $4, $5::text[], $6, $7::boolean) returning id, name, key_prefix, scopes, sandbox, last_used_at, created_at",
    [businessId, n, key.slice(0, 8), await sha256(key), sc, uid, sandbox === true]);
  return { ...view(row), key }; // the only time the full key is ever returned
}

export async function revokeKey(env, businessId, id) {
  const rows = await query(env, "update api_keys set revoked_at = now() where id = $1::uuid and business_id = $2::uuid and revoked_at is null returning id", [id, businessId]);
  if (!rows[0]) throw new HttpError("Key not found", 404);
}

// For /api/v1 routes: returns { businessId, keyId, scopes }. need is "read" or "write".
export async function requireApiKey(request, env, need = "read") {
  const m = (request.headers.get("Authorization") || "").match(/^Bearer (\S+)$/);
  const key = m ? m[1] : "";
  if (!KEY_RE.test(key)) throw new HttpError("Missing or invalid API key", 401);
  const [k] = await query(env, "select id, business_id, scopes, sandbox from api_keys where key_hash = $1 and revoked_at is null", [await sha256(key)]);
  if (!k) throw new HttpError("Missing or invalid API key", 401);
  if (!(await apiAllowed(env, k.business_id))) throw new HttpError("This business's plan does not include the developer API", 403);
  if (!k.scopes.includes(need)) throw new HttpError(`This key does not have the ${need} scope`, 403);
  await enforceRateLimit(env, "RL_API", "k:" + k.id);
  // At most one write a minute per key.
  await query(env, "update api_keys set last_used_at = now() where id = $1::uuid and (last_used_at is null or last_used_at < now() - interval '1 minute')", [k.id]);
  return { businessId: k.business_id, keyId: k.id, scopes: k.scopes, sandbox: !!k.sandbox };
}
