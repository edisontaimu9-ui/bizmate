import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, ANY_ROLE } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne, deleteOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { pushConfigured, pushToBusiness, isAllowedPushEndpoint } from "../lib/webpush.js";

// GET /api/push/key  -> { key } (empty string when the server has no VAPID keys)
export async function getPushKey(request, env) {
  await requireAuth(request, env);
  return json({ key: pushConfigured(env) ? String(env.VAPID_PUBLIC_KEY).trim() : "" });
}

// POST /api/push/subscribe  { endpoint, keys: { p256dh, auth } }
export async function subscribePush(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: ANY_ROLE });
  const body = await request.json().catch(() => ({}));
  const endpoint = String(body.endpoint || "");
  const p256dh = String(body.keys?.p256dh || "");
  const auth = String(body.keys?.auth || "");
  if (!endpoint || endpoint.length > 1000 || !isAllowedPushEndpoint(endpoint)) {
    throw new HttpError("Invalid push endpoint", 400);
  }
  if (!p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
    throw new HttpError("Invalid push keys", 400);
  }
  const userAgent = (request.headers.get("User-Agent") || "").slice(0, 200);
  const existing = await selectOne(env, "push_subscriptions", { endpoint });
  if (existing) {
    await updateOne(env, "push_subscriptions", { id: existing.id }, {
      business_id: businessId,
      user_uid: uid,
      p256dh,
      auth,
      user_agent: userAgent,
      last_error: null,
    });
  } else {
    await insertOne(env, "push_subscriptions", {
      business_id: businessId,
      user_uid: uid,
      endpoint,
      p256dh,
      auth,
      user_agent: userAgent,
    });
  }
  return json({ ok: true });
}

// POST /api/push/unsubscribe  { endpoint }
export async function unsubscribePush(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: ANY_ROLE });
  const body = await request.json().catch(() => ({}));
  const endpoint = String(body.endpoint || "");
  if (!endpoint) throw new HttpError("Missing endpoint", 400);
  await deleteOne(env, "push_subscriptions", { endpoint, business_id: businessId });
  return json({ ok: true });
}

// POST /api/push/test  -> sends a push to every device of the caller's business
export async function testPush(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: ANY_ROLE });
  if (!pushConfigured(env)) throw new HttpError("Push is not set up on the server", 400);
  const r = await pushToBusiness(env, businessId, { body: "Test notification. Push is working." });
  return json({ sent: r.sent, removed: r.removed, failed: r.failed });
}
