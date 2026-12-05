import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { checkWithMeta } from "./whatsappAccount.js";
import { listNumbers, addNumber, makeDefault, removeNumber, NumbersError } from "../lib/numbersAdmin.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function owner(request, env) {
  const { uid } = await requireAuth(request, env);
  return requireBusiness(env, uid, { roles: OWNER });
}

function wrap(err) {
  if (err instanceof NumbersError) return new HttpError(err.message, err.status);
  return err;
}

function idOf(params) {
  const id = String((params && params.id) || "");
  if (!UUID.test(id)) throw new HttpError("Number not found.", 404);
  return id;
}

// GET /api/whatsapp/numbers   (owner)
export async function getNumbers(request, env) {
  const businessId = await owner(request, env);
  return json(await listNumbers(env, businessId, new URL(request.url).origin));
}

// POST /api/whatsapp/numbers   { phoneNumberId, wabaId?, label?, accessToken, appSecret }
export async function postNumber(request, env) {
  const businessId = await owner(request, env);
  const body = await request.json().catch(() => ({}));
  try {
    await addNumber(env, businessId, body, { check: checkWithMeta });
  } catch (err) {
    throw wrap(err);
  }
  return json(await listNumbers(env, businessId, new URL(request.url).origin));
}

// POST /api/whatsapp/numbers/:id/default
export async function postDefaultNumber(request, env, params) {
  const businessId = await owner(request, env);
  try {
    await makeDefault(env, businessId, idOf(params));
  } catch (err) {
    throw wrap(err);
  }
  return json(await listNumbers(env, businessId, new URL(request.url).origin));
}

// DELETE /api/whatsapp/numbers/:id
export async function deleteNumber(request, env, params) {
  const businessId = await owner(request, env);
  try {
    await removeNumber(env, businessId, idOf(params));
  } catch (err) {
    throw wrap(err);
  }
  return json(await listNumbers(env, businessId, new URL(request.url).origin));
}
