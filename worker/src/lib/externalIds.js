import { query } from "./db.js";
import { apiErr, clip } from "./apiV1.js";

// I10: a customer's ids in other systems. BizMate owns phone and opt in; a call that matches by external id
// never changes the phone. business_id always comes from the API key.
const SYSTEM_RE = /^[a-z0-9_-]{1,30}$/;
const MAX_SYSTEMS = 5;

export function cleanExternalIds(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw apiErr("external_ids must be an object like {\"hubspot\": \"123\"}", 422);
  const out = {};
  for (const [k, raw] of Object.entries(v)) {
    const system = String(k).trim().toLowerCase();
    if (!SYSTEM_RE.test(system)) throw apiErr("An external_ids system name uses a to z, 0 to 9, - and _ (up to 30 characters)", 422);
    if (typeof raw !== "string" && typeof raw !== "number") throw apiErr(`external_ids.${system} must be a text or number`, 422);
    const id = clip(String(raw), 100);
    if (!id) throw apiErr(`external_ids.${system} is empty`, 422);
    out[system] = id;
  }
  if (Object.keys(out).length > MAX_SYSTEMS) throw apiErr(`At most ${MAX_SYSTEMS} systems per call`, 422);
  return out;
}

export async function idsFor(env, businessId, customerIds) {
  const map = new Map();
  if (!customerIds.length) return map;
  const rows = await query(env, "select customer_id, system, external_id from customer_external_ids where business_id = $1::uuid and customer_id = any($2::uuid[]) order by system", [businessId, customerIds]);
  for (const r of rows) {
    if (!map.has(r.customer_id)) map.set(r.customer_id, {});
    map.get(r.customer_id)[r.system] = r.external_id;
  }
  return map;
}

// The customer that already holds this id, if any.
export async function findByExternal(env, businessId, system, externalId) {
  const rows = await query(env, "select customer_id from customer_external_ids where business_id = $1::uuid and system = $2 and external_id = $3 limit 1", [businessId, system, externalId]);
  return rows[0]?.customer_id || null;
}

// Refuses when an id already belongs to a different customer. Call before any write.
export async function assertFree(env, businessId, ids, customerId) {
  for (const [system, id] of Object.entries(ids)) {
    const owner = await findByExternal(env, businessId, system, id);
    if (owner && owner !== customerId) throw apiErr(`${system} id ${id} already belongs to another customer`, 409, "external_id_conflict");
  }
}

export async function linkIds(env, businessId, customerId, ids) {
  for (const [system, id] of Object.entries(ids)) {
    await query(env,
      "insert into customer_external_ids (business_id, customer_id, system, external_id) values ($1::uuid, $2::uuid, $3, $4) " +
      "on conflict (customer_id, system) do update set external_id = excluded.external_id, synced_at = now()",
      [businessId, customerId, system, id]);
  }
}
