import { requireAuth } from "../middleware/requireAuth.js";
import { selectOne, selectMany, insertOne, updateOne, deleteOne } from "../lib/db.js";
import {
  encryptSecret,
  getSharedConfig,
  clearSharedConfigCache,
  PLATFORM_TOKEN_CONTEXT,
  PLATFORM_SECRET_CONTEXT,
} from "../lib/credentials.js";
import { checkWithMeta } from "./whatsappAccount.js";
import { json, HttpError } from "../lib/http.js";

// Platform admin: manages the SHARED WhatsApp setup (your own numbers) from the
// database, so adding a number never needs a Worker secret or a redeploy.
// An admin is a row in platform_admins with a verified sign-in email.

function randomHex(bytes) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function requireAdmin(request, env) {
  const identity = await requireAuth(request, env);
  const email = String(identity.email || "").trim().toLowerCase();
  if (!email || !identity.emailVerified) throw new HttpError("Not allowed", 403);
  let admin = null;
  try {
    admin = await selectOne(env, "platform_admins", { email });
  } catch (err) {
    console.error("platform_admins lookup failed:", err instanceof Error ? err.message : String(err));
  }
  if (!admin) throw new HttpError("Not allowed", 403);
  return identity;
}

async function overview(request, env) {
  const row = await selectOne(env, "platform_whatsapp", { id: 1 });
  const nums = await selectMany(env, "shared_numbers", {}, { order: "created_at.asc" });
  const cfg = await getSharedConfig(env);
  const used = await selectMany(env, "whatsapp_accounts", {});
  const byNumber = new Map(used.filter((a) => a.phone_number_id).map((a) => [String(a.phone_number_id), a.business_id]));
  return {
    hasAccessToken: Boolean(row && row.access_token_enc),
    hasAppSecret: Boolean(row && row.app_secret_enc),
    verifyToken: (row && row.verify_token) || null,
    webhookUrl: `${new URL(request.url).origin}/webhooks/whatsapp`,
    // true while the shared setup still leans on old Worker secrets
    usingEnvFallback: Boolean(
      (!row || !row.access_token_enc) && cfg.accessToken
    ) || Boolean((!row || !row.app_secret_enc) && cfg.appSecret),
    numbers: nums.map((n) => ({
      phone_number_id: n.phone_number_id,
      label: n.label,
      created_at: n.created_at,
      inUse: byNumber.has(String(n.phone_number_id)),
    })),
  };
}

// GET /api/admin/whatsapp
export async function getAdminWhatsapp(request, env) {
  await requireAdmin(request, env);
  return json(await overview(request, env));
}

// PATCH /api/admin/whatsapp  { accessToken?, appSecret?, newVerifyToken? }
// Blank values keep what is saved.
export async function updateAdminWhatsapp(request, env) {
  await requireAdmin(request, env);
  const body = await request.json().catch(() => ({}));
  const accessToken = String(body.accessToken ?? "").trim();
  const appSecret = String(body.appSecret ?? "").trim();
  if (accessToken.length > 1000 || appSecret.length > 200) throw new HttpError("Token or secret is too long", 422);

  const existing = await selectOne(env, "platform_whatsapp", { id: 1 });
  const data = { updated_at: new Date().toISOString() };
  if (accessToken) data.access_token_enc = await encryptSecret(env, accessToken, PLATFORM_TOKEN_CONTEXT);
  if (appSecret) data.app_secret_enc = await encryptSecret(env, appSecret, PLATFORM_SECRET_CONTEXT);
  if (!existing || !existing.verify_token || body.newVerifyToken === true) data.verify_token = randomHex(16);

  if (existing) await updateOne(env, "platform_whatsapp", { id: 1 }, data);
  else await insertOne(env, "platform_whatsapp", { id: 1, ...data });

  clearSharedConfigCache();
  return json(await overview(request, env));
}

// POST /api/admin/whatsapp/numbers  { phoneNumberId, label? }
export async function addSharedNumber(request, env) {
  await requireAdmin(request, env);
  const body = await request.json().catch(() => ({}));
  const phoneNumberId = String(body.phoneNumberId ?? "").trim();
  if (!/^\d{5,32}$/.test(phoneNumberId)) {
    throw new HttpError("Phone number ID must be the numeric ID from Meta", 422);
  }
  const label = String(body.label ?? "").trim().slice(0, 80) || null;

  const cfg = await getSharedConfig(env);
  if (!cfg.accessToken) throw new HttpError("Save the shared access token first.", 422);
  const check = await checkWithMeta(cfg.accessToken, phoneNumberId);
  if (!check.ok) throw new HttpError(`Meta did not accept this number with the shared token: ${check.error}`, 422);

  const owner = await selectOne(env, "whatsapp_accounts", { phone_number_id: phoneNumberId });
  if (owner && owner.access_token_enc) {
    throw new HttpError("A business already connected this number with its own token.", 409);
  }

  const existing = await selectOne(env, "shared_numbers", { phone_number_id: phoneNumberId });
  if (existing) await updateOne(env, "shared_numbers", { phone_number_id: phoneNumberId }, { label });
  else await insertOne(env, "shared_numbers", { phone_number_id: phoneNumberId, label: label || check.displayPhoneNumber || null });

  clearSharedConfigCache();
  return json(await overview(request, env));
}

// DELETE /api/admin/whatsapp/numbers/:id
export async function removeSharedNumber(request, env, params) {
  await requireAdmin(request, env);
  const id = String(params.id || "").trim();
  if (!/^\d{5,32}$/.test(id)) throw new HttpError("Invalid phone number ID", 422);
  await deleteOne(env, "shared_numbers", { phone_number_id: id });
  clearSharedConfigCache();
  return json(await overview(request, env));
}
