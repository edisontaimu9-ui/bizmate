import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { embeddedConfig, onboardEmbedded, retrySync, embeddedStatus, EmbeddedError } from "../lib/embeddedSignup.js";

async function owner(request, env) {
  const { uid } = await requireAuth(request, env);
  return requireBusiness(env, uid, { roles: OWNER });
}

function wrap(err) {
  if (err instanceof EmbeddedError) return new HttpError(err.message, err.status);
  return err;
}

// GET /api/whatsapp/embedded   (owner)
// What the WhatsApp page needs to show the Connect with Facebook button and the status of
// numbers connected that way. app id and config id are public values (the browser needs them).
export async function getEmbedded(request, env) {
  const businessId = await owner(request, env);
  const cfg = embeddedConfig(env);
  const status = await embeddedStatus(env, businessId);
  return json({ enabled: cfg.enabled, appId: cfg.appId, configId: cfg.configId, version: cfg.version, ...status });
}

// POST /api/whatsapp/embedded/complete   { code, event, wabaId, phoneNumberId? }   (owner)
export async function postEmbeddedComplete(request, env) {
  const businessId = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  try {
    const result = await onboardEmbedded(env, businessId, body);
    return json({ ok: true, ...result });
  } catch (err) {
    throw wrap(err);
  }
}

// POST /api/whatsapp/embedded/sync   { phoneNumberId }   (owner)
export async function postEmbeddedSync(request, env) {
  const businessId = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  const id = String(body.phoneNumberId ?? "").trim();
  if (!/^\d{5,32}$/.test(id)) throw new HttpError("phoneNumberId is required", 422);
  try {
    await retrySync(env, businessId, id);
  } catch (err) {
    throw wrap(err);
  }
  return json({ ok: true });
}
