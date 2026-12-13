import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne, query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { normalizePhone } from "../lib/phone.js";
import { loadCommerce } from "../lib/orderStore.js";
import { purchaseStatsMap } from "../lib/purchases.js";
import { emitEvent, customerData, customerUpdatedData } from "../lib/webhooks.js";
import { contactsCsv } from "../lib/contactExport.js";
import { conversationsCsvFile } from "../lib/conversationExport.js";
import { recordActivity } from "../lib/activity.js";

const MAX_CONTACTS = 5000;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 40;
const MAX_NAME_LEN = 120;
const MAX_FIELDS = 20;
const MAX_FIELD_KEY_LEN = 40;
const MAX_FIELD_VALUE_LEN = 200;
const CONSENT_VALUES = ["unknown", "opted_in", "opted_out"];

// Tags are stored lowercase so "VIP" and "vip" are the same tag.
export function cleanTags(input) {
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

export function cleanFields(input) {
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
  // WhatsApp contacts only: a website visitor has no number and cannot be messaged by template or sequence.
  // E5: other_channels = the other channels a merged profile is on (telegram, web).
  const rows = await query(
    env,
    `select c.*, (select coalesce(array_agg(distinct i.channel), '{}') from customer_identities i where i.customer_id = c.id and i.channel <> 'whatsapp') as other_channels ` +
      `from customers c where c.business_id = $1 and c.whatsapp_number is not null and c.merged_into is null order by c.first_seen_at desc limit ${MAX_CONTACTS}`,
    [businessId]
  ).catch(async () => {
    // Before the E5 SQL (no merged_into column): the plain list.
    return query(env, `select * from customers where business_id = $1 and whatsapp_number is not null order by first_seen_at desc limit ${MAX_CONTACTS}`, [businessId]);
  });
  // F6: with orders turned on, each contact also carries order_count, total_spent and last_order_at
  // (orders of profiles merged into it included). With orders off, or before the F1 SQL, the rows are
  // exactly as before, which is also how the pages know whether to show the purchase filters.
  const commerce = await loadCommerce(env, businessId).catch(() => null);
  if (commerce && commerce.enabled) {
    const stats = await purchaseStatsMap(env, businessId).catch((err) => {
      console.error("purchase stats failed:", err instanceof Error ? err.message : String(err));
      return null;
    });
    if (stats) {
      return json(rows.map((r) => {
        const x = stats.get(String(r.id));
        return { ...r, order_count: x ? x.order_count : 0, total_spent: x ? x.total_spent : 0, last_order_at: x ? x.last_order_at : null };
      }));
    }
  }
  return json(rows);
}

// GET /api/contacts/export  (I5a): owner and manager only, written to the activity log.
export async function exportContacts(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const out = await contactsCsv(env, businessId);
  await recordActivity(env, businessId, uid, "contacts_exported", { detail: { count: out.count } });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" });
  return json({ ...out, filename: `bizmate-contacts-${day}.csv` }, 200, { "Cache-Control": "no-store" });
}

// GET /api/contacts/chats-export  (I5c): owner and manager only, written to the activity log.
export async function exportChats(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const out = await conversationsCsvFile(env, businessId);
  await recordActivity(env, businessId, uid, "chats_exported", { detail: { count: out.count } });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" });
  return json({ ...out, filename: `bizmate-chats-${day}.csv` }, 200, { "Cache-Control": "no-store" });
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
    await emitEvent(env, businessId, "customer.created", customerData(created, "contacts")); // never throws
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
  if (Object.keys(patch).length) await emitEvent(env, businessId, "customer.updated", customerUpdatedData(updated, "contacts")); // never throws
  return json(updated);
}

const MAX_IMPORT_BATCH = 15; // keeps one request well under Workers' subrequest limit

// POST /api/contacts/import   { rows: [{ whatsappNumber, name?, tags?, customFields? }], hasConsent?, extraTags? }
// Imports up to MAX_IMPORT_BATCH rows per call. Existing numbers are updated,
// not duplicated: tags are merged, existing custom field values and names are
// kept, and hasConsent only moves "unknown" to "opted_in" (an opt-out is never
// overridden). Safe to repeat.
export async function importContacts(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const body = await request.json().catch(() => ({}));
  if (!Array.isArray(body.rows) || body.rows.length === 0) {
    throw new HttpError("rows must be a non-empty list", 422);
  }
  if (body.rows.length > MAX_IMPORT_BATCH) {
    throw new HttpError(`Send at most ${MAX_IMPORT_BATCH} rows at a time`, 422);
  }
  const extraTags = cleanTags(body.extraTags);
  const hasConsent = body.hasConsent === true;
  const now = new Date().toISOString();
  const result = { created: 0, updated: 0, invalid: [], failed: [] };

  for (let i = 0; i < body.rows.length; i++) {
    const row = body.rows[i] || {};
    const number = normalizePhone(row.whatsappNumber);
    if (number.length < 9 || number.length > 15) {
      result.invalid.push(i);
      continue;
    }
    try {
      const name = cleanName(row.name);
      const tags = cleanTags([...cleanTags(row.tags), ...extraTags]);
      const fields = row.customFields && typeof row.customFields === "object" && !Array.isArray(row.customFields)
        ? cleanFields(row.customFields)
        : {};
      const filters = { business_id: businessId, whatsapp_number: number };
      const existing = await selectOne(env, "customers", filters);

      if (existing) {
        const patch = {
          tags: cleanTags([...(existing.tags || []), ...tags]),
          custom_fields: { ...fields, ...(existing.custom_fields || {}) },
        };
        if (name && !existing.name) patch.name = name;
        if (hasConsent && existing.opt_in_status === "unknown") {
          Object.assign(patch, consentPatch("opted_in", now), { opt_in_source: "csv_import" });
        }
        await updateOne(env, "customers", { id: existing.id, business_id: businessId }, patch);
        result.updated++;
      } else {
        const data = { ...filters, name, tags, custom_fields: { ...fields } };
        if (hasConsent) Object.assign(data, consentPatch("opted_in", now), { opt_in_source: "csv_import" });
        await insertOne(env, "customers", data);
        result.created++;
      }
    } catch (err) {
      console.error("Contact import row failed", err);
      result.failed.push(i);
    }
  }
  return json(result);
}
