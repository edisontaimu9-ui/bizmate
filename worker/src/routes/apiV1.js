import { query, selectOne, insertOne, updateOne } from "../lib/db.js";
import { json } from "../lib/http.js";
import { normalizePhone } from "../lib/phone.js";
import { assertCanAdd } from "../lib/planLimits.js";
import { syncStockStates } from "../lib/stockSync.js";
import { ORDER_STATUSES, PAYMENT_STATUSES, cleanStockFields } from "../lib/orders.js";
import { cleanTags, cleanFields } from "./contacts.js";
import { apiErr, reader, writer, decodeCursor, pageLimit, listBody, oneOf, uuidParam, clip, rejectUnknown, UUID_RE } from "../lib/apiV1.js";
import { buildOpenApi } from "../lib/openapi.js";
import { sendExternalMessage } from "../lib/externalSend.js";
import { emitEvent, customerData, customerUpdatedData } from "../lib/webhooks.js";
import { cleanExternalIds, idsFor, findByExternal, assertFree, linkIds } from "../lib/externalIds.js";

// I2: public API v1. Business always comes from the API key (requireApiKey), never from the request.
const num = (v) => (v === null || v === undefined ? v : Number(v));

// ---------------- customers ----------------
const customerView = (r, ext) => ({
  id: r.id, phone: r.whatsapp_number || null, name: r.name || null, tags: r.tags || [], custom_fields: r.custom_fields || {},
  opt_in_status: r.opt_in_status, opt_in_at: r.opt_in_at || null, opt_in_source: r.opt_in_source || null, opted_out_at: r.opted_out_at || null,
  first_seen_at: r.first_seen_at, last_message_at: r.last_message_at || null, external_ids: ext || {},
});
const OPT = ["unknown", "opted_in", "opted_out"];

const listCustomers = reader(async ({ env, k, url }) => {
  const limit = pageLimit(url);
  const cur = decodeCursor(url.searchParams.get("cursor"));
  const args = [k.businessId];
  const where = ["c.business_id = $1::uuid", "c.merged_into is null"];
  const phone = url.searchParams.get("phone");
  if (phone) { args.push(normalizePhone(phone)); where.push(`c.whatsapp_number = $${args.length}`); }
  const tag = url.searchParams.get("tag");
  if (tag) { args.push(String(tag).trim().toLowerCase()); where.push(`$${args.length} = any(c.tags)`); }
  const opt = url.searchParams.get("opt_in_status");
  if (opt) { args.push(oneOf(opt, OPT, "opt_in_status")); where.push(`c.opt_in_status = $${args.length}`); }
  if (cur) {
    if (typeof cur.t !== "string" || !UUID_RE.test(String(cur.id))) throw apiErr("The cursor is not valid", 400, "bad_cursor");
    args.push(cur.t, cur.id);
    where.push(`(c.first_seen_at, c.id) < ($${args.length - 1}::timestamptz, $${args.length}::uuid)`);
  }
  const extSystem = url.searchParams.get("external_system");
  const extId = url.searchParams.get("external_id");
  if (extSystem || extId) {
    if (!extSystem || !extId) throw apiErr("Send external_system and external_id together", 400);
    args.push(extSystem.trim().toLowerCase(), extId);
    where.push(`exists (select 1 from customer_external_ids x where x.customer_id = c.id and x.system = $${args.length - 1} and x.external_id = $${args.length})`);
  }
  const rows = await query(env, `select c.*, c.first_seen_at::text as _cur from customers c where ${where.join(" and ")} order by c.first_seen_at desc, c.id desc limit ${limit + 1}`, args);
  const ext = await idsFor(env, k.businessId, rows.slice(0, limit).map((r) => r.id));
  return listBody(rows, limit, (r) => ({ t: r._cur, id: r.id }), (r) => customerView(r, ext.get(r.id)));
});

const getCustomer = reader(async ({ env, k, params }) => {
  const row = await selectOne(env, "customers", { id: uuidParam(params.id), business_id: k.businessId });
  if (!row || row.merged_into) throw apiErr("Customer not found", 404);
  return { data: customerView(row, (await idsFor(env, k.businessId, [row.id])).get(row.id)) };
});

const CUSTOMER_FIELDS = ["phone", "name", "tags", "custom_fields", "opt_in_status", "opt_in_source", "external_ids"];

const upsertCustomer = writer(async ({ env, k, body }) => {
  rejectUnknown(body, CUSTOMER_FIELDS);
  const number = normalizePhone(body.phone);
  if (number.length < 9 || number.length > 15) throw apiErr("phone must be a number with country code, for example 265881234567", 422);
  const name = "name" in body ? (clip(body.name, 120) || null) : undefined;
  const tags = "tags" in body ? cleanTags(body.tags) : [];
  const fields = "custom_fields" in body ? cleanFields(body.custom_fields) : null;
  const opt = "opt_in_status" in body ? oneOf(body.opt_in_status, OPT, "opt_in_status") : "unknown";
  const optSource = clip(body.opt_in_source, 60) || "api";
  const ext = "external_ids" in body ? cleanExternalIds(body.external_ids) : {};
  const now = new Date().toISOString();
  const filters = { business_id: k.businessId, whatsapp_number: number };

  const apply = async (existing) => {
    // A number that belongs to a merged profile updates the profile it was merged into.
    let row = existing;
    if (row.merged_into) row = (await selectOne(env, "customers", { id: row.merged_into, business_id: k.businessId })) || row;
    const patch = {};
    if (tags.length) patch.tags = cleanTags([...(row.tags || []), ...tags]);
    if (fields) patch.custom_fields = { ...(row.custom_fields || {}), ...fields }; // the values sent win
    if (name !== undefined && name) patch.name = name;
    if (opt === "opted_out" && row.opt_in_status !== "opted_out") Object.assign(patch, { opt_in_status: "opted_out", opted_out_at: now });
    if (opt === "opted_in" && row.opt_in_status === "unknown") Object.assign(patch, { opt_in_status: "opted_in", opt_in_at: now, opt_in_source: optSource }); // never overrides an opt out
    await assertFree(env, k.businessId, ext, row.id); // refuses before anything is written
    const updated = await updateOne(env, "customers", { id: row.id, business_id: k.businessId }, patch);
    await linkIds(env, k.businessId, row.id, ext);
    if (Object.keys(patch).length) await emitEvent(env, k.businessId, "customer.updated", customerUpdatedData(updated, "api")); // never throws
    return { status: 200, body: { data: { ...customerView(updated, (await idsFor(env, k.businessId, [row.id])).get(row.id)), created: false } } };
  };

  // Phone first. With no phone match, an id we already hold finds the customer: BizMate owns the phone, so a different phone is ignored.
  let existing = await selectOne(env, "customers", filters);
  if (!existing) {
    for (const [system, id] of Object.entries(ext)) {
      const cid = await findByExternal(env, k.businessId, system, id);
      if (cid) { existing = await selectOne(env, "customers", { id: cid, business_id: k.businessId }); break; }
    }
  }
  if (existing) return apply(existing);
  await assertFree(env, k.businessId, ext, null);
  const data = { ...filters, name: name || null, tags, custom_fields: fields || {} };
  if (opt === "opted_in") Object.assign(data, { opt_in_status: "opted_in", opt_in_at: now, opt_in_source: optSource });
  if (opt === "opted_out") Object.assign(data, { opt_in_status: "opted_out", opted_out_at: now });
  try {
    const created = await insertOne(env, "customers", data);
    await linkIds(env, k.businessId, created.id, ext);
    await emitEvent(env, k.businessId, "customer.created", customerData(created, "api")); // never throws
    return { status: 201, body: { data: { ...customerView(created, ext), created: true } } };
  } catch (err) {
    const raced = await selectOne(env, "customers", filters);
    if (raced) return apply(raced);
    throw err;
  }
});

// ---------------- orders (read only) ----------------
const itemView = (i) => ({ line: i.line_no, product_id: i.product_id || null, name: i.name, sku: i.sku || "", unit_price: num(i.unit_price), qty: i.qty, line_total: num(i.line_total) });
const orderView = (o, items) => ({
  id: o.id, order_no: o.order_no, status: o.status, payment_status: o.payment_status, payment_method: o.payment_method || "",
  subtotal: num(o.subtotal), total: num(o.total), currency: o.currency, customer_id: o.customer_id || null, customer_name: o.customer_name || "",
  customer_phone: o.customer_phone || "", delivery_address: o.delivery_address || "", note: o.note || "", tracking_note: o.tracking_note || "",
  channel: o.channel, source: o.source, created_at: o.created_at, updated_at: o.updated_at, items: items || [],
});
async function itemsFor(env, businessId, ids) {
  const map = new Map();
  if (!ids.length) return map;
  const rows = await query(env, "select * from order_items where business_id = $1::uuid and order_id = any($2::uuid[]) order by order_id, line_no", [businessId, ids]);
  for (const r of rows) { if (!map.has(r.order_id)) map.set(r.order_id, []); map.get(r.order_id).push(itemView(r)); }
  return map;
}

const listOrders = reader(async ({ env, k, url }) => {
  const limit = pageLimit(url);
  const cur = decodeCursor(url.searchParams.get("cursor"));
  const args = [k.businessId];
  const where = ["business_id = $1::uuid"];
  const st = url.searchParams.get("status");
  if (st) { args.push(oneOf(st, ORDER_STATUSES, "status")); where.push(`status = $${args.length}`); }
  const ps = url.searchParams.get("payment_status");
  if (ps) { args.push(oneOf(ps, PAYMENT_STATUSES, "payment_status")); where.push(`payment_status = $${args.length}`); }
  const cu = url.searchParams.get("customer_id");
  if (cu) { args.push(uuidParam(cu, "customer_id")); where.push(`customer_id = $${args.length}::uuid`); }
  if (cur) {
    if (!Number.isInteger(cur.n)) throw apiErr("The cursor is not valid", 400, "bad_cursor");
    args.push(cur.n); where.push(`order_no < $${args.length}::int`);
  }
  const rows = await query(env, `select * from orders where ${where.join(" and ")} order by order_no desc limit ${limit + 1}`, args);
  const page = rows.slice(0, limit);
  const items = await itemsFor(env, k.businessId, page.map((r) => r.id));
  const out = listBody(rows, limit, (r) => ({ n: r.order_no }), (r) => orderView(r, items.get(r.id)));
  return out;
});

const getOrder = reader(async ({ env, k, params }) => {
  const id = String(params.id);
  let row = null;
  if (/^\d{1,9}$/.test(id)) row = (await query(env, "select * from orders where business_id = $1::uuid and order_no = $2::int", [k.businessId, Number(id)]))[0];
  else row = await selectOne(env, "orders", { id: uuidParam(id), business_id: k.businessId });
  if (!row) throw apiErr("Order not found", 404);
  const items = await itemsFor(env, k.businessId, [row.id]);
  return { data: orderView(row, items.get(row.id)) };
});

// ---------------- products ----------------
const productView = (p) => ({
  id: p.id, type: p.type, name: p.name, description: p.description || "", price: num(p.price), currency: p.currency, category: p.category || "",
  availability: p.availability, enabled: p.enabled, image_url: p.image_url || null, stock_qty: p.stock_qty === undefined ? null : p.stock_qty,
  sku: p.sku || "", created_at: p.created_at, updated_at: p.updated_at,
});
const PRODUCT_FIELDS = ["type", "name", "description", "price", "currency", "category", "availability", "enabled", "stock_qty", "sku"];

function cleanProduct(body, { create }) {
  rejectUnknown(body, PRODUCT_FIELDS);
  const d = {};
  if (create || "name" in body) {
    const n = clip(body.name, 120);
    if (!n) throw apiErr("name is required (1 to 120 characters)", 422);
    d.name = n;
  }
  if ("type" in body) d.type = oneOf(body.type, ["product", "service"], "type");
  if ("description" in body) d.description = clip(body.description, 2000);
  if ("price" in body) {
    if (body.price === null || body.price === "") d.price = null;
    else {
      const p = Number(body.price);
      if (!Number.isFinite(p) || p < 0 || p > 1000000000) throw apiErr("price must be a number from 0 up, or null for no price", 422);
      d.price = Math.round(p * 100) / 100;
    }
  }
  if ("currency" in body) {
    const c = String(body.currency ?? "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw apiErr("currency must be a 3 letter code such as MWK", 422);
    d.currency = c;
  }
  if ("category" in body) d.category = clip(body.category, 60);
  if ("availability" in body) d.availability = oneOf(body.availability, ["available", "unavailable"], "availability");
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") throw apiErr("enabled must be true or false", 422);
    d.enabled = body.enabled;
  }
  try { Object.assign(d, cleanStockFields(body)); } catch (e) { throw apiErr(e.message, 422); }
  return d;
}

const listProducts = reader(async ({ env, k, url }) => {
  const limit = pageLimit(url);
  const cur = decodeCursor(url.searchParams.get("cursor"));
  const args = [k.businessId];
  const where = ["business_id = $1::uuid"];
  const av = url.searchParams.get("availability");
  if (av) { args.push(oneOf(av, ["available", "unavailable"], "availability")); where.push(`availability = $${args.length}`); }
  const ty = url.searchParams.get("type");
  if (ty) { args.push(oneOf(ty, ["product", "service"], "type")); where.push(`type = $${args.length}`); }
  const sku = url.searchParams.get("sku");
  if (sku) { args.push(clip(sku, 60)); where.push(`sku = $${args.length}`); }
  if (cur) {
    if (typeof cur.t !== "string" || !UUID_RE.test(String(cur.id))) throw apiErr("The cursor is not valid", 400, "bad_cursor");
    args.push(cur.t, cur.id);
    where.push(`(created_at, id) < ($${args.length - 1}::timestamptz, $${args.length}::uuid)`);
  }
  const rows = await query(env, `select *, created_at::text as _cur from products where ${where.join(" and ")} order by created_at desc, id desc limit ${limit + 1}`, args);
  return listBody(rows, limit, (r) => ({ t: r._cur, id: r.id }), productView);
});

const getProduct = reader(async ({ env, k, params }) => {
  const row = await selectOne(env, "products", { id: uuidParam(params.id), business_id: k.businessId });
  if (!row) throw apiErr("Product not found", 404);
  return { data: productView(row) };
});

const createProduct = writer(async ({ env, k, body }) => {
  const d = cleanProduct(body, { create: true });
  await assertCanAdd(env, k.businessId, "products");
  const row = await insertOne(env, "products", { business_id: k.businessId, ...d });
  return { status: 201, body: { data: productView(row) } };
});

const patchProduct = writer(async ({ env, k, params, body }) => {
  const id = uuidParam(params.id);
  const existing = await selectOne(env, "products", { id, business_id: k.businessId });
  if (!existing) throw apiErr("Product not found", 404);
  const d = cleanProduct(body, { create: false });
  if (!Object.keys(d).length) throw apiErr("Send at least one field to change", 422);
  const updates = { ...d, updated_at: new Date().toISOString() };
  if ("availability" in d && d.availability !== existing.availability) updates.auto_unavailable = false; // a hand change is the owner's, as in the app
  let row = await updateOne(env, "products", { id, business_id: k.businessId }, updates);
  const flips = await syncStockStates(env, k.businessId);
  if (flips.down || flips.up) row = (await selectOne(env, "products", { id, business_id: k.businessId })) || row;
  return { status: 200, body: { data: productView(row) } };
});

// ---------------- conversations (summary only, no message text) ----------------
const conversationView = (r) => ({
  id: r.id, customer_id: r.customer_id, customer_name: r.customer_name || null, customer_phone: r.customer_phone || null,
  channel: r.channel || "whatsapp", status: r.status, last_message_preview: r.last_message_preview || "", last_message_at: r.last_message_at || null, created_at: r.created_at,
});
const listConversations = reader(async ({ env, k, url }) => {
  const limit = pageLimit(url);
  const cur = decodeCursor(url.searchParams.get("cursor"));
  const args = [k.businessId];
  const where = ["cv.business_id = $1::uuid"];
  const st = url.searchParams.get("status");
  if (st) { args.push(oneOf(st, ["assistant", "human", "closed"], "status")); where.push(`cv.status = $${args.length}`); }
  const cu = url.searchParams.get("customer_id");
  if (cu) { args.push(uuidParam(cu, "customer_id")); where.push(`cv.customer_id = $${args.length}::uuid`); }
  if (cur) {
    if (typeof cur.t !== "string" || !UUID_RE.test(String(cur.id))) throw apiErr("The cursor is not valid", 400, "bad_cursor");
    args.push(cur.t, cur.id);
    where.push(`(coalesce(cv.last_message_at, cv.created_at), cv.id) < ($${args.length - 1}::timestamptz, $${args.length}::uuid)`);
  }
  const rows = await query(env,
    "select cv.id, cv.customer_id, cv.status, cv.channel, cv.last_message_preview, cv.last_message_at, cv.created_at, cu.name as customer_name, cu.whatsapp_number as customer_phone, " +
    "coalesce(cv.last_message_at, cv.created_at)::text as _cur from conversations cv join customers cu on cu.id = cv.customer_id and cu.business_id = cv.business_id " +
    `where ${where.join(" and ")} order by coalesce(cv.last_message_at, cv.created_at) desc, cv.id desc limit ${limit + 1}`, args);
  return listBody(rows, limit, (r) => ({ t: r._cur, id: r.id }), conversationView);
});

// ---------------- messages ----------------
// The sending rules live in lib/externalSend.js, shared with the inbound hook URL (I4).
const sendMessage = writer(async ({ env, k, body }) => sendExternalMessage(env, k.businessId, body, "api"));

const openapi = async () => json(buildOpenApi(V1_ROUTES), 200, { "Cache-Control": "public, max-age=300" });

// One list for the router and for the OpenAPI file, so they cannot drift apart (a test checks it).
export const V1_ROUTES = [
  ["GET", "/api/v1/customers", listCustomers, "read"],
  ["POST", "/api/v1/customers", upsertCustomer, "write"],
  ["GET", "/api/v1/customers/:id", getCustomer, "read"],
  ["GET", "/api/v1/orders", listOrders, "read"],
  ["GET", "/api/v1/orders/:id", getOrder, "read"],
  ["GET", "/api/v1/products", listProducts, "read"],
  ["POST", "/api/v1/products", createProduct, "write"],
  ["GET", "/api/v1/products/:id", getProduct, "read"],
  ["PATCH", "/api/v1/products/:id", patchProduct, "write"],
  ["GET", "/api/v1/conversations", listConversations, "read"],
  ["POST", "/api/v1/messages", sendMessage, "write"],
];
export const v1Openapi = openapi;
