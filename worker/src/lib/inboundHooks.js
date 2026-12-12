import { query } from "./db.js";
import { HttpError } from "./http.js";
import { apiAllowed } from "./apiKeys.js";
import { planFor, limitOf } from "./planLimits.js";

// I4: inbound hook URLs. A business makes a hook, gets https://<api>/hooks/in/<key> once, and an outside
// system (a form, Zapier, a payment tool) POSTs to it to make BizMate message a customer. The key in the
// URL is the secret: shown once, stored only as a SHA-256 hash, never logged. The business always comes
// from the hook, never from the body.
const MAX_ACTIVE = 5;
export const HOOK_RE = /^bzh_[0-9a-f]{48}$/;

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

// Days are counted in Malawi time so "today" matches the owner's day.
const TODAY = "(now() at time zone 'Africa/Blantyre')::date";

const view = (r) => ({
  id: r.id, name: r.name, prefix: r.key_prefix, last_used_at: r.last_used_at, created_at: r.created_at,
  sent_today: Number(r.sent_today || 0), sent_30d: Number(r.sent_30d || 0), refused_30d: Number(r.refused_30d || 0), recorded_30d: Number(r.recorded_30d || 0),
});

export function cleanHookName(v) {
  const n = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!n || n.length > 40) throw new HttpError("Give the hook a name of 1 to 40 characters", 422);
  return n;
}

export async function listHooks(env, businessId) {
  const rows = await query(env,
    "select h.id, h.name, h.key_prefix, h.last_used_at, h.created_at, " +
    `coalesce(sum(c.sent) filter (where c.day = ${TODAY}), 0) as sent_today, ` +
    `coalesce(sum(c.sent) filter (where c.day > ${TODAY} - 30), 0) as sent_30d, ` +
    `coalesce(sum(c.refused) filter (where c.day > ${TODAY} - 30), 0) as refused_30d, ` +
    `coalesce(sum(c.recorded) filter (where c.day > ${TODAY} - 30), 0) as recorded_30d ` +
    "from inbound_hooks h left join hook_counts c on c.hook_id = h.id where h.business_id = $1::uuid and h.revoked_at is null " +
    "group by h.id order by h.created_at desc", [businessId]);
  return rows.map(view);
}

export async function createHook(env, businessId, uid, { name }) {
  if (!(await apiAllowed(env, businessId))) throw new HttpError("Your plan does not include the developer API and hooks. Open Plan and billing to choose a bigger plan.", 409);
  const n = cleanHookName(name);
  const [{ c }] = await query(env, "select count(*)::int as c from inbound_hooks where business_id = $1::uuid and revoked_at is null", [businessId]);
  if (c >= MAX_ACTIVE) throw new HttpError(`You can have ${MAX_ACTIVE} active hooks. Remove one first.`, 409);
  const key = "bzh_" + hex(crypto.getRandomValues(new Uint8Array(24)));
  const [row] = await query(env,
    "insert into inbound_hooks (business_id, name, key_prefix, key_hash, created_by) values ($1::uuid, $2, $3, $4, $5) returning id, name, key_prefix, last_used_at, created_at",
    [businessId, n, key.slice(0, 8), await sha256(key), uid]);
  return { ...view(row), key }; // the only time the full key is ever returned
}

export async function revokeHook(env, businessId, id) {
  const rows = await query(env, "update inbound_hooks set revoked_at = now() where id = $1::uuid and business_id = $2::uuid and revoked_at is null returning id", [id, businessId]);
  if (!rows[0]) throw new HttpError("Hook not found", 404);
}

// For /hooks/in/:key. Same answer for a wrong, malformed or removed key, so nothing can be probed.
export async function findHook(env, key) {
  if (!HOOK_RE.test(String(key || ""))) throw new HttpError("Not found", 404);
  const [h] = await query(env, "select id, business_id, key_prefix from inbound_hooks where key_hash = $1 and revoked_at is null", [await sha256(key)]);
  if (!h) throw new HttpError("Not found", 404);
  return h;
}

// Best effort, never throws: a counting problem must not fail or repeat a send.
export async function bumpHook(env, hook, field) {
  const col = field === "sent" || field === "recorded" ? field : "refused";
  try {
    await query(env,
      `insert into hook_counts (hook_id, business_id, day, ${col}) values ($1::uuid, $2::uuid, ${TODAY}, 1) on conflict (hook_id, day) do update set ${col} = hook_counts.${col} + 1`,
      [hook.id, hook.business_id]);
    await query(env, "update inbound_hooks set last_used_at = now() where id = $1::uuid and (last_used_at is null or last_used_at < now() - interval '1 minute')", [hook.id]);
  } catch (err) {
    console.error("hook count not kept", err instanceof Error ? err.message : String(err));
  }
}

// I4b: messages sent by outside systems (API and hooks together) today, in Malawi time, against the plan's
// external_messages_per_day. A missing limit means no limit. Both numbers are null if the lookup fails, so a
// billing problem never blocks sending. The count is read from the chat messages (source api or hook).
export async function externalUsage(env, businessId) {
  try {
    const plan = await planFor(env, businessId);
    const limit = limitOf(plan, "external_messages_per_day");
    const [r] = await query(env,
      "select count(*)::int as n from messages where business_id = $1::uuid and source in ('api', 'hook') and created_at >= (date_trunc('day', now() at time zone 'Africa/Blantyre') at time zone 'Africa/Blantyre')",
      [businessId]);
    return { plan, limit, used: Number(r?.n || 0) };
  } catch (err) {
    console.error("external usage not read", err instanceof Error ? err.message : String(err));
    return { plan: null, limit: null, used: null };
  }
}
