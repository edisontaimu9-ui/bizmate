import { query } from "./db.js";
import { HttpError } from "./http.js";

// I11a: request log per API key. Method, path (no query string), status and time only, never bodies or headers.
// The newest KEEP rows per key are kept.
const KEEP = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Never throws: logging must not change an answer.
export async function logApiCall(env, k, request, status, startedAt) {
  try {
    if (!k || !k.keyId) return;
    const path = new URL(request.url).pathname.slice(0, 200);
    await query(env, "insert into api_request_log (business_id, key_id, method, path, status, ms) values ($1::uuid, $2::uuid, $3, $4, $5::int, $6::int)",
      [k.businessId, k.keyId, request.method, path, status, Math.max(0, Math.round(Date.now() - startedAt))]);
    if (Math.random() < 0.1) {
      await query(env, "delete from api_request_log where key_id = $1::uuid and id < (select min(id) from (select id from api_request_log where key_id = $1::uuid order by id desc limit " + KEEP + ") t)", [k.keyId]);
    }
  } catch (err) {
    console.error("api log not written", err instanceof Error ? err.message : String(err));
  }
}

export async function listApiLog(env, businessId, keyId) {
  if (!UUID_RE.test(String(keyId))) throw new HttpError("Key not found", 404);
  const [key] = await query(env, "select id from api_keys where id = $1::uuid and business_id = $2::uuid", [keyId, businessId]);
  if (!key) throw new HttpError("Key not found", 404);
  const rows = await query(env, "select method, path, status, ms, created_at from api_request_log where key_id = $1::uuid and business_id = $2::uuid order by id desc limit " + KEEP, [keyId, businessId]);
  return rows;
}
