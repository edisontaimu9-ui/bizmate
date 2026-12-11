import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, selectMany, insertOne, updateOne, query } from "../lib/db.js";
import { getAccessTokenForBusiness } from "../lib/credentials.js";
import { syncBlock } from "../lib/catalogGuard.js";
import { buildItems, toCsv, toBatchEntry } from "../lib/catalogItems.js";
import { json, HttpError } from "../lib/http.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const BATCH = 500;
const DEFAULTS = { catalog_id: "", website_url: "", brand: "", visible: false, last_synced_at: null, last_sync_summary: "", auto_sync: false, auto_sync_error: "" };

async function loadSettings(env, businessId) {
  return (await selectOne(env, "catalog_settings", { business_id: businessId })) || { business_id: businessId, ...DEFAULTS };
}

function cleanSettings(b) {
  const d = {};
  if ("catalog_id" in b) {
    const id = String(b.catalog_id ?? "").trim();
    if (id && !/^\d{5,30}$/.test(id)) throw new HttpError("The catalogue ID is a number, like 1234567890123456", 422);
    d.catalog_id = id;
  }
  if ("website_url" in b) {
    const u = String(b.website_url ?? "").trim();
    if (u && !/^https:\/\/[^\s]+\.[^\s]+$/i.test(u)) throw new HttpError("The website address must start with https://", 422);
    if (u.length > 300) throw new HttpError("The website address is too long", 422);
    d.website_url = u;
  }
  if ("brand" in b) d.brand = String(b.brand ?? "").trim().slice(0, 100);
  if ("auto_sync" in b) d.auto_sync = !!b.auto_sync; // F10: checked against the saved catalogue, website and number in updateCatalogSettings
  return d;
}

// Map a Meta error to something the owner can act on.
export function metaError(err, what) {
  const code = err?.code;
  const msg = String(err?.message || "Unknown error");
  if (code === 190) return new HttpError("Meta rejected the access token (expired or invalid). Save a new token on the WhatsApp page.", 502);
  if (code === 200 || code === 10 || code === 100 || /permission/i.test(msg)) {
    return new HttpError(`Meta said no (${what}): ${msg}. The access token needs permission to manage the catalogue (catalog_management), and your business must have access to this catalogue.`, 502);
  }
  return new HttpError(`Meta error (${what}): ${msg}`, 502);
}

export async function graphPost(env, token, path, params, what) {
  const res = await fetch(`${GRAPH}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw metaError(data?.error, what);
  return data;
}

async function collect(env, businessId, settings) {
  const [products, business] = await Promise.all([
    selectMany(env, "products", { business_id: businessId }, { order: "created_at.asc" }),
    selectOne(env, "businesses", { id: businessId }),
  ]);
  return buildItems(products, settings, business?.name);
}

// GET /api/catalog-settings
export async function getCatalogSettings(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  return json(await loadSettings(env, businessId));
}

// PATCH /api/catalog-settings { catalog_id?, website_url?, brand? }
export async function updateCatalogSettings(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const data = cleanSettings(await request.json().catch(() => ({})));
  const existing = await selectOne(env, "catalog_settings", { business_id: businessId });
  if (data.auto_sync) {
    // F10: automatic updates need what the Sync button needs, and are not for a shared number.
    const merged = { ...DEFAULTS, ...(existing || {}), ...data };
    const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
    const blocked = await syncBlock(env, account);
    if (blocked) throw new HttpError(blocked, 403);
    if (!merged.catalog_id) throw new HttpError("Save your catalogue ID first.", 422);
    if (!merged.website_url) throw new HttpError("Save your website address first. Meta needs a link for every product.", 422);
    data.auto_sync_error = "";
    data.auto_sync_retry_at = null;
  }
  if (!existing) return json(await insertOne(env, "catalog_settings", { business_id: businessId, ...data }), 201);
  return json(await updateOne(env, "catalog_settings", { business_id: businessId }, { ...data, updated_at: new Date().toISOString() }));
}

// POST /api/catalog/export  -> { csv, count, skipped }
// A file the owner can upload by hand in Commerce Manager (no token needed).
export async function exportCatalog(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const settings = await loadSettings(env, businessId);
  if (!settings.website_url) throw new HttpError("Save your website address first. Meta needs a link for every product.", 422);
  const { items, skipped } = await collect(env, businessId, settings);
  if (!items.length) throw new HttpError("No products are ready. Each needs a price and a photo.", 422);
  return json({ csv: toCsv(items), count: items.length, skipped });
}

// POST /api/catalog/sync
// Sends every ready product to the connected Meta catalogue.
export async function syncCatalog(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const settings = await loadSettings(env, businessId);
  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  const blocked = await syncBlock(env, account);
  if (blocked) throw new HttpError(blocked, 403);
  if (!settings.catalog_id) throw new HttpError("Save your catalogue ID first.", 422);
  if (!settings.website_url) throw new HttpError("Save your website address first. Meta needs a link for every product.", 422);
  const syncStarted = new Date().toISOString();
  const { items, skipped } = await collect(env, businessId, settings);
  if (!items.length) throw new HttpError("No products are ready. Each needs a price and a photo.", 422);

  let token;
  try {
    token = await getAccessTokenForBusiness(env, businessId);
  } catch {
    throw new HttpError("Connect WhatsApp first (WhatsApp page) so there is an access token to use.", 422);
  }

  let sent = 0;
  const problems = [];
  for (let i = 0; i < items.length; i += BATCH) {
    const chunk = items.slice(i, i + BATCH);
    const data = await graphPost(env, token, `${settings.catalog_id}/items_batch`, {
      item_type: "PRODUCT_ITEM",
      allow_upsert: "true",
      requests: JSON.stringify(chunk.map(toBatchEntry)),
    }, "catalogue upload");
    sent += chunk.length;
    for (const v of data?.validation_status || []) {
      if (v?.errors?.length) problems.push(`${v.retailer_id}: ${v.errors.map((e) => e?.message || e).join("; ")}`.slice(0, 200));
    }
  }

  const summary = `Sent ${sent} products${skipped.length ? `, skipped ${skipped.length}` : ""}${problems.length ? `, ${problems.length} rejected by Meta` : ""}.`;
  await updateOne(env, "catalog_settings", { business_id: businessId }, {
    last_synced_at: new Date().toISOString(),
    last_sync_summary: summary,
  });
  // F10: what was just sent is up to date in Meta, so the automatic update does not send it again.
  await query(env, "update products set meta_synced_at = $2::timestamptz where business_id = $1::uuid and id = any($3::uuid[])", [businessId, syncStarted, items.map((i) => i.id)]).catch(() => {});
  return json({ sent, skipped, problems: problems.slice(0, 10), summary });
}

// POST /api/catalog/visibility { visible: boolean }
// Shows or hides the catalogue icon on the WhatsApp business profile.
export async function setCatalogVisibility(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  if (typeof body.visible !== "boolean") throw new HttpError("visible must be true or false", 422);
  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  if (!account?.phone_number_id) throw new HttpError("Connect WhatsApp first.", 422);
  let token;
  try {
    token = await getAccessTokenForBusiness(env, businessId);
  } catch {
    throw new HttpError("Connect WhatsApp first so there is an access token to use.", 422);
  }
  await graphPost(env, token, `${account.phone_number_id}/whatsapp_commerce_settings`, { is_catalog_visible: String(body.visible) }, "catalogue visibility");
  const existing = await selectOne(env, "catalog_settings", { business_id: businessId });
  if (existing) await updateOne(env, "catalog_settings", { business_id: businessId }, { visible: body.visible, updated_at: new Date().toISOString() });
  else await insertOne(env, "catalog_settings", { business_id: businessId, visible: body.visible });
  return json({ visible: body.visible });
}
