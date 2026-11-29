import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne } from "../lib/db.js";
import { isAllowedPhoneNumberId } from "../lib/whatsapp.js";
import { json, HttpError } from "../lib/http.js";

// GET /api/whatsapp
export async function getWhatsAppAccount(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  return json(account || { business_id: businessId, status: "disconnected" });
}

// PATCH /api/whatsapp   { phoneNumberId, wabaId? }
// Records which Meta phone number belongs to this business, so the webhook
// can route inbound messages to the right business. This does NOT perform
// the actual registration with Meta — that still happens in Meta's own
// dashboard/API. This is just BizMate's own record of the connection.
// A phone_number_id can belong to only ONE business (checked here and
// enforced by a unique index), otherwise inbound messages could be routed
// to the wrong business.
export async function updateWhatsAppAccount(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const body = await request.json().catch(() => ({}));
  const phoneNumberId = String(body.phoneNumberId ?? "").trim();
  if (!/^\d{5,32}$/.test(phoneNumberId)) {
    throw new HttpError("phoneNumberId is required and must be the numeric Phone number ID from Meta", 422);
  }
  const wabaId = body.wabaId == null || body.wabaId === "" ? null : String(body.wabaId).trim();
  if (wabaId !== null && !/^\d{5,32}$/.test(wabaId)) {
    throw new HttpError("wabaId must be numeric", 422);
  }

  // The shared token can send from every number in the Meta account, so only
  // pre-approved IDs may be linked (see isAllowedPhoneNumberId).
  if (!isAllowedPhoneNumberId(env, phoneNumberId)) {
    throw new HttpError("This phone number isn't enabled for BizMate yet. Contact support to have it approved.", 403);
  }

  const taken = await selectOne(env, "whatsapp_accounts", { phone_number_id: phoneNumberId });
  if (taken && taken.business_id !== businessId) {
    throw new HttpError("This phone number is already connected to another business.", 409);
  }

  const existing = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  const data = {
    phone_number_id: phoneNumberId,
    waba_id: wabaId,
    status: "connected",
    connected_at: new Date().toISOString(),
  };

  const account = existing
    ? await updateOne(env, "whatsapp_accounts", { business_id: businessId }, data)
    : await insertOne(env, "whatsapp_accounts", { business_id: businessId, ...data });

  return json(account);
}
