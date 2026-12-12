import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { query } from "../lib/db.js";
import { recordActivity } from "../lib/activity.js";
import { apiAllowed } from "../lib/apiKeys.js";
import { enforceRateLimit } from "../lib/rateLimit.js";
import { apiErr, fail } from "../lib/apiV1.js";
import { sendExternalMessage } from "../lib/externalSend.js";
import { recordExternalEvent } from "../lib/externalEvents.js";
import { listHooks, createHook, revokeHook, findHook, bumpHook, sha256, externalUsage } from "../lib/inboundHooks.js";

// I4: owner routes for hooks (Firebase login, owner only) and the public receiver POST /hooks/in/:key.
const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY = 65536;
const IDEM_RE = /^[A-Za-z0-9_.:-]{8,64}$/;
const STALE_CLAIM = "2 minutes";
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));

async function owner(request, env) {
  const { uid } = await requireAuth(request, env);
  return { uid, businessId: await requireBusiness(env, uid, { roles: OWNER }) };
}
async function status(env, businessId) {
  try {
    const use = await externalUsage(env, businessId);
    return { enabled: await apiAllowed(env, businessId), hooks: await listHooks(env, businessId), daily_limit: use.limit, used_today: use.used };
  } catch (err) {
    console.error("hooks list failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Inbound hooks are not set up yet", 503);
  }
}

// GET /api/developer/hooks
export async function getHooks(request, env) {
  const { businessId } = await owner(request, env);
  return json(await status(env, businessId), 200, NO_STORE);
}
// POST /api/developer/hooks { name } -> the full address, once
export async function postHook(request, env) {
  const { uid, businessId } = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  const made = await createHook(env, businessId, uid, body && typeof body === "object" ? body : {});
  const { key, ...rest } = made;
  await recordActivity(env, businessId, uid, "hook_created", { detail: { name: made.name } });
  return json({ created: { ...rest, url: `${new URL(request.url).origin}/hooks/in/${key}` }, ...(await status(env, businessId)) }, 201, NO_STORE);
}
// DELETE /api/developer/hooks/:id
export async function deleteHook(request, env, params) {
  const { uid, businessId } = await owner(request, env);
  if (!isUuid(params.id)) throw new HttpError("Hook not found", 404);
  await revokeHook(env, businessId, params.id);
  await recordActivity(env, businessId, uid, "hook_revoked", {});
  return json(await status(env, businessId), 200, NO_STORE);
}

// POST /hooks/in/:key  (no bearer: the key in the address is the secret)
// Body is the same as POST /api/v1/messages: customer_id or phone, and text or template.
// Or, to record only (I4c): event external.order or external.payment. See docs/inbound-hooks.md.
// Idempotency: send an Idempotency-Key header, or "idempotency_key" in the body (for tools that cannot set headers).
export async function receiveHook(request, env, params) {
  let claimed = null;
  let hook = null;
  try {
    hook = await findHook(env, params.key);
    await enforceRateLimit(env, "RL_HOOK", "h:" + hook.id);
    if (!(await apiAllowed(env, hook.business_id))) throw apiErr("This business's plan does not include the developer API and hooks", 403);

    const raw = await request.text();
    if (raw.length > MAX_BODY) throw apiErr("The request body is too large", 413);
    let body;
    try { body = JSON.parse(raw); } catch { throw apiErr("The body is not valid JSON", 400, "bad_json"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw apiErr("The body must be a JSON object", 400, "bad_json");

    const idem = String(request.headers.get("Idempotency-Key") || body.idempotency_key || "");
    delete body.idempotency_key;
    if (!IDEM_RE.test(idem)) throw apiErr("Send an Idempotency-Key header (or idempotency_key in the body) of 8 to 64 characters (letters, digits and _ . : -). Use a new value for each new message and the same value when you retry.", 400, "idempotency_key_required");
    const hash = await sha256(JSON.stringify(body));

    if (Math.random() < 0.1) await query(env, "delete from hook_idempotency where hook_id = $1::uuid and created_at < now() - interval '24 hours'", [hook.id]).catch(() => {});
    const claim = () => query(env, "insert into hook_idempotency (hook_id, business_id, idem_key, request_hash) values ($1::uuid, $2::uuid, $3, $4) on conflict do nothing returning idem_key", [hook.id, hook.business_id, idem, hash]);
    let got;
    try { got = await claim(); } catch (e) {
      console.error("hook idempotency claim failed", e instanceof Error ? e.message : String(e));
      throw apiErr("Hooks are not available yet on this server", 503, "unavailable"); // before db/i4.sql
    }
    if (!got[0]) {
      const [row] = await query(env, "select request_hash, status, response from hook_idempotency where hook_id = $1::uuid and idem_key = $2", [hook.id, idem]);
      if (row && row.request_hash !== hash) throw apiErr("This Idempotency-Key was already used for a different message. Use a new key for a new message.", 422, "idempotency_mismatch");
      if (row && row.status) return json(row.response, row.status, { ...NO_STORE, "Idempotent-Replayed": "true" });
      await query(env, `delete from hook_idempotency where hook_id = $1::uuid and idem_key = $2 and status is null and created_at < now() - interval '${STALE_CLAIM}'`, [hook.id, idem]);
      got = await claim();
      if (!got[0]) throw apiErr("A request with this Idempotency-Key is still running. Wait a few seconds and retry with the same key.", 409, "in_progress");
    }
    claimed = idem;

    const isEvent = "event" in body;
    const out = isEvent ? await recordExternalEvent(env, hook.business_id, hook.id, body) : await sendExternalMessage(env, hook.business_id, body, "hook");
    claimed = null; // done: from here on an error must not release the key
    await bumpHook(env, hook, isEvent ? "recorded" : "sent");
    await query(env, "update hook_idempotency set status = $3::int, response = $4::jsonb where hook_id = $1::uuid and idem_key = $2", [hook.id, idem, out.status, out.body])
      .catch((e) => console.error("hook answer not stored", e instanceof Error ? e.message : String(e)));
    return json(out.body, out.status, NO_STORE);
  } catch (err) {
    if (claimed && hook) await query(env, "delete from hook_idempotency where hook_id = $1::uuid and idem_key = $2 and status is null", [hook.id, claimed]).catch(() => {});
    // I4b: every refusal of a real hook counts (bad body, missing idempotency key, a sending rule, the daily cap).
    // Not a wrong address (no hook yet) and not the per minute slow down (429 without a code).
    if (hook && err && err.status && !(err.status === 429 && err.code !== "daily_limit")) await bumpHook(env, hook, "refused");
    return fail(err);
  }
}
