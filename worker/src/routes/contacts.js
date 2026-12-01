import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, selectMany, insertOne, updateOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { normalizePhone } from "../lib/phone.js";

const MAX_CONTACTS = 5000;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 40;
const MAX_NAME_LEN = 120;
const MAX_FIELDS = 20;
const MAX_FIELD_KEY_LEN = 40;
const MAX_FIELD_VALUE_LEN = 200;
const CONSENT_VALUES = ["unknown", "opted_in", "opted_out"];

// Tags are stored lowercase so "VIP" and "vip" are the same tag.
function cleanTags(input) {
  const raw = Array.isArray(input) ? input : String(input ?? "").split(",");
  const out = [];
  for (const t of raw) {
    const tag = String(t).trim().toLowerCase().replace(/\s+/g, " ").slice(0, MAX_TAG_LEN);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, MAX_TAGS);
}

function cleanName(input) {
  const n = String(input ?? "").trim().slice(0, MAX_NAME_LEN);
  return n || null;
}

function cleanFields(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError("customFields must be an object", 422);
  }
  const out = Object.create(null);
  let count = 0;
  for (const [k, v] of Object.entries(input)) {
    const key = String(k).trim().slice(0, MAX_FIELD_KEY_LEN);
    const value = String(v ?? "").trim().slice(0, MAX_FIELD_VALUE_LEN);
    if (!key || !value) continue;
    out[key] = value;
    if (++count >= MAX_FIELDS) break;
  }
  return out;
}

function consentPatch(status, now) {
  const patch = { opt_in_status: status };
  if (status === "opted_in") {
    patch.opt_in_at = now;
    patch.opt_in_source = "owner_manual";
  }
  if (status === "opted_out") {
    patch.opted_out_at = now;
  }
  return patch;
}

// GET /api/contacts
export async function listContacts(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const rows = await selectMany(env, "customers", { business_id: businessId }, { order: "first_seen_at.desc", limit: MAX_CONTACTS });
  return json(rows);
}

// POST /api/contacts   { whatsappNumber, name?, tags?, hasConsent? }
// Adds a contact, or updates it if the number already exists. hasConsent
// only moves a contact from "unknown" to "opted_in"; it never overrides an
// opt-out.
export async function createContact(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const body = await request.json().catch(() => ({}));
  const number = normalizePhone(body.whatsappNumber);
  if (number.length < 9 || number.length > 15) {
    throw new HttpError("Enter a valid phone number with country code", 422);
  }
  const name = cleanName(body.name);
  const tags = cleanTags(body.tags);
  const now = new Date().toISOString();
  const filters = { business_id: businessId, whatsapp_number: number };

  const update = async (existing) => {
    const patch = { tags: cleanTags([...(existing.tags || []), ...tags]) };
    if (name && !existing.name) patch.name = name;
    if (body.hasConsent === true && existing.opt_in_status === "unknown") {
      Object.assign(patch, consentPatch("opted_in", now));
    }
    const updated = await updateOne(env, "customers", { id: existing.id, business_id: businessId }, patch);
    return json({ ...updated, created: false });
  };

  const existing = await selectOne(env, "customers", filters);
  if (existing) return update(existing);

  const row = { ...filters, name, tags };
  if (body.hasConsent === true) Object.assign(row, consentPatch("opted_in", now));
  try {
    const created = await insertOne(env, "customers", row);
    return json({ ...created, created: true });
  } catch (err) {
    const raced = await selectOne(env, "customers", filters);
    if (raced) return update(raced);
    throw err;
  }
}

// PATCH /api/contacts/:id   { name?, tags?, customFields?, optInStatus? }
export async function updateContact(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const existing = await selectOne(env, "customers", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Contact not found", 404);

  const body = await request.json().catch(() => ({}));
  const patch = {};
  if ("name" in body) patch.name = cleanName(body.name);
  if ("tags" in body) patch.tags = cleanTags(body.tags);
  if ("customFields" in body) patch.custom_fields = cleanFields(body.customFields);
  if ("optInStatus" in body) {
    if (!CONSENT_VALUES.includes(body.optInStatus)) {
      throw new HttpError("optInStatus must be 'unknown', 'opted_in', or 'opted_out'", 422);
    }
    Object.assign(patch, consentPatch(body.optInStatus, new Date().toISOString()));
  }

  const updated = await updateOne(env, "customers", { id: params.id, business_id: businessId }, patch);
  return json(updated);
}
