import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { apiAllowed } from "../lib/apiKeys.js";
import { EVENTS, listEndpoints, createEndpoint, updateEndpoint, deleteEndpoint, listDeliveries, sendTest } from "../lib/webhooks.js";

// I3: owner routes for outgoing webhooks (Firebase login, owner only). The secret is returned once, on create.
const NO_STORE = { "Cache-Control": "no-store" };
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));
async function owner(request, env) {
  const { uid } = await requireAuth(request, env);
  return { uid, businessId: await requireBusiness(env, uid, { roles: OWNER }) };
}
function id(params) {
  if (!isUuid(params.id)) throw new HttpError("Webhook address not found", 404);
  return String(params.id).toLowerCase();
}
async function status(env, businessId) {
  try {
    return { enabled: await apiAllowed(env, businessId), events: EVENTS, endpoints: await listEndpoints(env, businessId) };
  } catch (err) {
    console.error("webhooks list failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Webhooks are not set up yet", 503);
  }
}

// GET /api/developer/webhooks
export async function getWebhooks(request, env) {
  const { businessId } = await owner(request, env);
  return json(await status(env, businessId), 200, NO_STORE);
}
// POST /api/developer/webhooks { url, events?, description? }
export async function postWebhook(request, env) {
  const { uid, businessId } = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  const created = await createEndpoint(env, businessId, uid, body && typeof body === "object" ? body : {});
  return json({ created, ...(await status(env, businessId)) }, 201, NO_STORE);
}
// PATCH /api/developer/webhooks/:id { enabled?, events?, description? }
export async function patchWebhook(request, env, params) {
  const { businessId } = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  await updateEndpoint(env, businessId, id(params), body && typeof body === "object" ? body : {});
  return json(await status(env, businessId), 200, NO_STORE);
}
// DELETE /api/developer/webhooks/:id
export async function removeWebhook(request, env, params) {
  const { businessId } = await owner(request, env);
  await deleteEndpoint(env, businessId, id(params));
  return json(await status(env, businessId), 200, NO_STORE);
}
// POST /api/developer/webhooks/:id/test
export async function testWebhook(request, env, params) {
  const { businessId } = await owner(request, env);
  return json(await sendTest(env, businessId, id(params)), 200, NO_STORE);
}
// GET /api/developer/webhooks/:id/deliveries (newest 25, no payloads)
export async function webhookDeliveries(request, env, params) {
  const { businessId } = await owner(request, env);
  return json({ deliveries: await listDeliveries(env, businessId, id(params)) }, 200, NO_STORE);
}
