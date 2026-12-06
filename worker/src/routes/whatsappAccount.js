import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne } from "../lib/db.js";
import {
  isAllowedPhoneNumberId,
  encryptSecret,
  decryptSecret,
  tokenContext,
  secretContext,
} from "../lib/credentials.js";
import { json, HttpError } from "../lib/http.js";
import { mirrorAccount } from "../lib/numbersMirror.js";
import { numberByPhoneId } from "../lib/numberLookup.js";

const GRAPH = "https://graph.facebook.com/v21.0";

function randomHex(bytes) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Ask Meta whether this token can see this phone number. Proves the owner
// pasted a working token that belongs to that number.
export async function checkWithMeta(accessToken, phoneNumberId) {
  let res;
  try {
    res = await fetch(`${GRAPH}/${phoneNumberId}?fields=display_phone_number,verified_name`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    return { ok: false, error: "Could not reach Meta. Try again." };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: (data && data.error && data.error.message) || `Meta returned ${res.status}` };
  }
  return { ok: true, displayPhoneNumber: data.display_phone_number || null, verifiedName: data.verified_name || null };
}

// Never returns the encrypted credentials, only whether they exist.
async function describe(request, env, account, businessId, { live = false } = {}) {
  if (!account) return { business_id: businessId, status: "disconnected" };
  const own = Boolean(account.access_token_enc);
  const out = {
    business_id: account.business_id,
    status: account.status,
    phone_number_id: account.phone_number_id,
    waba_id: account.waba_id,
    connected_at: account.connected_at,
    mode: account.phone_number_id ? (own ? "own" : "shared") : null,
    hasAccessToken: own,
    hasAppSecret: Boolean(account.app_secret_enc),
  };
  if (own && account.webhook_key) {
    out.webhookUrl = `${new URL(request.url).origin}/webhooks/whatsapp/${account.webhook_key}`;
    out.verifyToken = account.verify_token;
  }
  if (own && live && account.status === "connected") {
    try {
      const token = await decryptSecret(env, account.access_token_enc, tokenContext(account.business_id));
      const check = await checkWithMeta(token, account.phone_number_id);
      out.tokenValid = check.ok;
      if (check.ok) out.displayPhoneNumber = check.displayPhoneNumber;
      else out.tokenError = check.error;
    } catch (err) {
      console.error("WhatsApp token check failed:", err instanceof Error ? err.message : String(err));
      out.tokenValid = false;
      out.tokenError = "Could not read the saved token. Save your token again.";
    }
  }
  return out;
}

// GET /api/whatsapp
export async function getWhatsAppAccount(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  return json(await describe(request, env, account, businessId, { live: true }));
}

// PATCH /api/whatsapp   { phoneNumberId, wabaId?, accessToken?, appSecret? }
//
// Two modes:
//  - own credentials (default): the owner brings their OWN Meta app. The
//    token and app secret are encrypted at rest, the token is checked against
//    Meta, and the business gets its own webhook URL + verify token. On later
//    saves a blank token/secret keeps the stored one.
//  - shared (legacy): the number is one of yours (added on the admin page,
//    stored in the shared_numbers table) and uses the shared token from the
//    database.
// A phone_number_id can belong to only ONE business (checked here and
// enforced by a unique index).
export async function updateWhatsAppAccount(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });

  const body = await request.json().catch(() => ({}));
  const phoneNumberId = String(body.phoneNumberId ?? "").trim();
  if (!/^\d{5,32}$/.test(phoneNumberId)) {
    throw new HttpError("phoneNumberId is required and must be the numeric Phone number ID from Meta", 422);
  }
  const wabaId = body.wabaId == null || body.wabaId === "" ? null : String(body.wabaId).trim();
  if (wabaId !== null && !/^\d{5,32}$/.test(wabaId)) {
    throw new HttpError("wabaId must be numeric", 422);
  }
  const accessToken = String(body.accessToken ?? "").trim();
  const appSecret = String(body.appSecret ?? "").trim();
  if (accessToken.length > 1000 || appSecret.length > 200) throw new HttpError("Token or secret is too long", 422);

  const taken = await numberByPhoneId(env, phoneNumberId); // D1c-2: also the extra numbers
  if (taken && taken.business_id !== businessId) {
    throw new HttpError("This phone number is already connected to another business.", 409);
  }
  if (taken && taken.business_id === businessId && taken.is_default === false) {
    throw new HttpError("This number is already added as an extra number. Use Set as default in Your numbers to make it your main one.", 409);
  }

  const existing = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  // D6: a number connected with Facebook has no pasted token or secret. Editing it by hand
  // here would break it, so the owner disconnects it first.
  if (existing && existing.phone_number_id && existing.status === "connected") {
    const current = await numberByPhoneId(env, existing.phone_number_id);
    if (current && current.connection === "embedded") {
      throw new HttpError("This number is connected with Facebook. Disconnect it first to enter details by hand.", 409);
    }
  }
  const ownMode = Boolean(accessToken || appSecret || (existing && existing.access_token_enc) || !(await isAllowedPhoneNumberId(env, phoneNumberId)));

  const data = {
    phone_number_id: phoneNumberId,
    waba_id: wabaId,
    status: "connected",
    connected_at: new Date().toISOString(),
  };

  if (ownMode) {
    if (!accessToken && !(existing && existing.access_token_enc)) {
      throw new HttpError("Paste your WhatsApp access token from Meta.", 422);
    }
    if (!appSecret && !(existing && existing.app_secret_enc)) {
      throw new HttpError("Paste your Meta app secret (App settings → Basic).", 422);
    }

    // Validate with the token that will actually be used.
    const tokenToCheck = accessToken || (await decryptSecret(env, existing.access_token_enc, tokenContext(businessId)));
    const check = await checkWithMeta(tokenToCheck, phoneNumberId);
    if (!check.ok) {
      throw new HttpError(`Meta did not accept these details: ${check.error}`, 422);
    }

    if (accessToken) data.access_token_enc = await encryptSecret(env, accessToken, tokenContext(businessId));
    if (appSecret) data.app_secret_enc = await encryptSecret(env, appSecret, secretContext(businessId));
    if (!existing || !existing.webhook_key) data.webhook_key = randomHex(24);
    if (!existing || !existing.verify_token) data.verify_token = randomHex(16);
  }

  const account = existing
    ? await updateOne(env, "whatsapp_accounts", { business_id: businessId }, data)
    : await insertOne(env, "whatsapp_accounts", { business_id: businessId, ...data });
  await mirrorAccount(env, account, { previous: existing && existing.phone_number_id }); // D1a, never throws

  return json(await describe(request, env, account, businessId));
}

// DELETE /api/whatsapp — disconnect: wipes this business's stored
// credentials and webhook key. Sending and receiving stop immediately.
export async function disconnectWhatsAppAccount(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const existing = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  if (!existing) return json({ business_id: businessId, status: "disconnected" });
  const account = await updateOne(env, "whatsapp_accounts", { business_id: businessId }, {
    status: "disconnected",
    phone_number_id: null,
    waba_id: null,
    connected_at: null,
    access_token_enc: null,
    app_secret_enc: null,
    verify_token: null,
    webhook_key: null,
  });
  await mirrorAccount(env, account); // D1a, never throws
  return json(await describe(request, env, account, businessId));
}
