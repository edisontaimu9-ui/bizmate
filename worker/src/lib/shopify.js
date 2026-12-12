import { query, selectOne } from "./db.js";
import { encryptSecret, decryptSecret } from "./credentials.js";
import { HttpError } from "./http.js";
import { roomFor } from "./planLimits.js";

// F12 Shopify product import, slice 1.
//
// One way, Shopify into BizMate, run by the owner from the Products page.
// STOCK RULE (decided by the owner): BizMate owns stock after the first import.
// A product's stock_qty is copied from Shopify ONLY when the row is created.
// Every later import updates price and photo and adds new products, and never
// writes stock_qty (or name, description, category, availability, enabled, sku).
// The rule lives in ONE place: the DO UPDATE list in UPSERT_SQL below.
//
// One BizMate product per Shopify variant. products.import_source = 'shopify',
// products.import_ref = the variant id. F13 (WooCommerce) can reuse the same
// columns and upsertImported().

export const API_VERSION_DEFAULT = "2026-04";
export const PAGE_PRODUCTS = 10; // Shopify limits one query to 1000 cost points
export const PAGE_VARIANTS = 20;

const DOMAIN_RE = /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,200}$/;
const CURSOR_RE = /^[A-Za-z0-9+/=_-]{1,500}$/;

export const shopifyTokenContext = (businessId) => `${businessId}:shopify_token`;

function clip(v, max) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

// Only real myshopify.com hosts are ever called (the token is sent there).
export function cleanShopDomain(input) {
  let s = String(input ?? "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "");
  const admin = s.match(/^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]{0,60})/);
  if (admin) s = `${admin[1]}.myshopify.com`;
  s = s.replace(/[/?#].*$/, "");
  if (!DOMAIN_RE.test(s)) {
    throw new HttpError("Use the shop address that ends in .myshopify.com, like my-shop.myshopify.com", 422);
  }
  return s;
}

export function cleanShopToken(input) {
  const t = String(input ?? "").trim();
  if (!TOKEN_RE.test(t)) throw new HttpError("That does not look like an Admin API access token. Copy it again from your Shopify custom app.", 422);
  return t;
}

export function cleanCursor(input) {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input !== "string" || !CURSOR_RE.test(input)) throw new HttpError("Bad import position", 422);
  return input;
}

function apiVersion(env) {
  const v = String(env?.SHOPIFY_API_VERSION || "");
  return /^\d{4}-\d{2}$/.test(v) ? v : API_VERSION_DEFAULT;
}

export async function shopifyGraphql(env, domain, token, text, variables = {}) {
  let res;
  try {
    res = await fetch(`https://${domain}/admin/api/${apiVersion(env)}/graphql.json`, {
      method: "POST",
      redirect: "manual", // never forward the token to another host (Workers has no "error" mode)
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query: text, variables }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError("Could not reach Shopify. Check the shop address and try again.", 502);
  }
  if (res.status >= 300 && res.status < 400) throw new HttpError("Shopify redirected the request. Use the shop's own .myshopify.com address.", 502);
  if (res.status === 401) throw new HttpError("Shopify rejected the access token. Create a new one in your Shopify custom app and paste it again.", 502);
  if (res.status === 403) throw new HttpError("Shopify refused this token. In your custom app turn on read_products and read_inventory, install it, and paste the new token.", 502);
  if (res.status === 404 || res.status === 423) throw new HttpError("Shopify does not know this shop address, or the shop is not open.", 502);
  if (res.status === 429) throw new HttpError("Shopify asked us to slow down. Wait a few seconds and press Continue.", 429);
  if (res.status >= 500) throw new HttpError("Shopify had a problem. Try again in a minute.", 502);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new HttpError(`Shopify answered with an error (${res.status}).`, 502);
  if (Array.isArray(body.errors) && body.errors.length) {
    const first = body.errors[0] || {};
    const code = first.extensions?.code;
    const msg = String(first.message || "");
    if (code === "THROTTLED") throw new HttpError("Shopify asked us to slow down. Wait a few seconds and press Continue.", 429);
    if (code === "ACCESS_DENIED" || /access denied/i.test(msg)) {
      throw new HttpError("The access token is missing a permission. In your custom app turn on read_products and read_inventory, install it again, and paste the new token.", 502);
    }
    throw new HttpError(`Shopify error: ${clip(msg, 160) || "unknown"}`, 502);
  }
  if (!body.data) throw new HttpError("Shopify sent no data.", 502);
  return body.data;
}

const SHOP_QUERY = "query { shop { name currencyCode } }";

const PRODUCTS_QUERY = `query ($first: Int!, $after: String, $variants: Int!) {
  shop { currencyCode }
  products(first: $first, after: $after, query: "status:active") {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      title
      description
      productType
      featuredMedia { preview { image { url } } }
      variants(first: $variants) {
        pageInfo { hasNextPage }
        nodes { id title sku price inventoryQuantity inventoryItem { tracked } image { url } }
      }
    }
  }
}`;

function httpsUrl(u) {
  return typeof u === "string" && /^https:\/\/[^\s]+$/.test(u) && u.length <= 1000 ? u : null;
}

// Shopify page -> rows for the upsert. Pure, no network.
export function mapProducts(nodes, currency) {
  const rows = [];
  let truncated = 0;
  for (const p of nodes || []) {
    const variants = p?.variants?.nodes || [];
    if (p?.variants?.pageInfo?.hasNextPage) truncated++;
    const productPhoto = httpsUrl(p?.featuredMedia?.preview?.image?.url);
    for (const v of variants) {
      if (!v?.id) continue;
      const vt = clip(v.title, 80);
      const suffix = vt && vt !== "Default Title" ? ` (${vt})` : "";
      const named = clip(p.title, 120 - suffix.length) + suffix;
      if (!named) continue;
      const price = Number(v.price);
      const tracked = v.inventoryItem?.tracked === true;
      const qty = v.inventoryQuantity === null || v.inventoryQuantity === undefined ? NaN : Number(v.inventoryQuantity); // no number from Shopify = not counted
      rows.push({
        ref: String(v.id),
        name: named,
        description: clip(p.description, 600),
        category: clip(p.productType, 60),
        price: Number.isFinite(price) && price >= 0 && price < 1e10 ? Math.round(price * 100) / 100 : null,
        currency: clip(currency, 6) || null,
        image_url: httpsUrl(v?.image?.url) || productPhoto,
        sku: clip(v.sku, 60),
        // null means "BizMate does not count it" (same meaning as products.stock_qty null)
        stock_qty: tracked && Number.isFinite(qty) ? Math.min(1000000, Math.max(0, Math.trunc(qty))) : null,
      });
    }
  }
  return { rows, truncated };
}

// stock_qty and sku are in the INSERT only. They are deliberately NOT in the
// DO UPDATE list: that is the "BizMate owns stock after the first import" rule.
// The photo is replaced only when it is empty or an earlier Shopify photo, so a
// photo the owner uploaded in BizMate is kept. Unchanged rows are not touched
// (updated_at stays, so the automatic Meta catalogue update has nothing to resend).
const IMAGE_NEXT =
  "case when products.image_url is null or products.image_url = '' or exists (select 1 from jsonb_array_elements_text($4::jsonb) p where starts_with(products.image_url, p)) " +
  "then coalesce(excluded.image_url, products.image_url) else products.image_url end";

export const UPSERT_SQL =
  "with src as (select * from jsonb_to_recordset($3::jsonb) as x(ref text, name text, description text, category text, price numeric, currency text, image_url text, sku text, stock_qty integer, availability text)), " +
  "up as (insert into products (business_id, type, name, description, price, currency, category, availability, enabled, image_url, sku, stock_qty, import_source, import_ref) " +
  "select $1::uuid, 'product', name, coalesce(description, ''), price, coalesce(currency, 'MWK'), coalesce(category, ''), coalesce(availability, 'available'), true, image_url, coalesce(sku, ''), stock_qty, $2::text, ref from src " +
  "on conflict (business_id, import_source, import_ref) where import_ref is not null do update set " +
  "price = excluded.price, currency = excluded.currency, image_url = " + IMAGE_NEXT + ", updated_at = now() " +
  "where products.price is distinct from excluded.price or products.currency is distinct from excluded.currency or products.image_url is distinct from (" + IMAGE_NEXT + ") " +
  "returning (xmax = 0) as inserted) " +
  "select count(*) filter (where inserted)::int as created, count(*) filter (where not inserted)::int as updated from up";

// photoPrefixes: photos starting with one of these came from the shop and may be replaced.
export async function upsertImported(env, businessId, source, rows, photoPrefixes = ["https://cdn.shopify.com/"]) {
  const seen = new Set();
  const unique = rows.filter((r) => (seen.has(r.ref) ? false : seen.add(r.ref)));
  if (!unique.length) return { created: 0, updated: 0, unchanged: 0 };
  // G4b-1: plan limit. Items already imported are still updated; new ones stop at the room left.
  let list = unique;
  let blocked = 0;
  const { limit, room } = await roomFor(env, businessId, "products");
  if (limit !== null) {
    const have = await query(env, "select import_ref from products where business_id = $1::uuid and import_source = $2::text and import_ref = any($3::text[])", [businessId, source, unique.map((r) => String(r.ref))]);
    const known = new Set(have.map((h) => String(h.import_ref)));
    let left = room;
    list = unique.filter((r) => known.has(String(r.ref)) || (left > 0 ? (left--, true) : false));
    blocked = unique.length - list.length;
  }
  if (!list.length) return { created: 0, updated: 0, unchanged: 0, blocked };
  const [r] = await query(env, UPSERT_SQL, [businessId, source, JSON.stringify(list), JSON.stringify(photoPrefixes)]);
  const created = Number(r?.created || 0);
  const updated = Number(r?.updated || 0);
  return { created, updated, unchanged: Math.max(0, list.length - created - updated), blocked };
}

export async function shopifyStatus(env, businessId) {
  const c = await selectOne(env, "shopify_connections", { business_id: businessId });
  if (!c) return { connected: false };
  return {
    connected: true,
    shop_domain: c.shop_domain,
    shop_name: c.shop_name,
    shop_currency: c.shop_currency,
    connected_at: c.connected_at,
    last_import_at: c.last_import_at,
  };
}

// Checks the token against Shopify first; nothing is saved if Shopify says no.
// The token is stored encrypted and is never returned by any route.
export async function connectShop(env, businessId, domainInput, tokenInput) {
  const domain = cleanShopDomain(domainInput);
  const token = cleanShopToken(tokenInput);
  const data = await shopifyGraphql(env, domain, token, SHOP_QUERY);
  const shop = data.shop || {};
  const enc = await encryptSecret(env, token, shopifyTokenContext(businessId));
  await query(
    env,
    "insert into shopify_connections (business_id, shop_domain, shop_name, shop_currency, token_enc) values ($1::uuid, $2, $3, $4, $5) " +
      "on conflict (business_id) do update set shop_domain = excluded.shop_domain, shop_name = excluded.shop_name, shop_currency = excluded.shop_currency, token_enc = excluded.token_enc, connected_at = now(), last_import_at = case when shopify_connections.shop_domain = excluded.shop_domain then shopify_connections.last_import_at else null end",
    [businessId, domain, clip(shop.name, 100), clip(shop.currencyCode, 6), enc]
  );
  return shopifyStatus(env, businessId);
}

export async function disconnectShop(env, businessId) {
  await query(env, "delete from shopify_connections where business_id = $1::uuid", [businessId]);
  return { connected: false };
}

// One page (PAGE_PRODUCTS products) per call, so a request stays far under the
// Workers Free plan limit of 50 subrequests (1 Shopify call + 1 database call
// + 1 to read the connection + 1 to stamp the end). The browser loops on next_cursor.
export async function importPage(env, businessId, cursorInput) {
  const cursor = cleanCursor(cursorInput);
  const conn = await selectOne(env, "shopify_connections", { business_id: businessId });
  if (!conn) throw new HttpError("Connect your Shopify shop first.", 409);
  let token;
  try {
    token = await decryptSecret(env, conn.token_enc, shopifyTokenContext(businessId));
  } catch {
    throw new HttpError("The saved Shopify token could not be read. Disconnect and connect again.", 409);
  }
  const data = await shopifyGraphql(env, conn.shop_domain, token, PRODUCTS_QUERY, { first: PAGE_PRODUCTS, after: cursor, variants: PAGE_VARIANTS });
  const page = data.products || { nodes: [], pageInfo: {} };
  const { rows, truncated } = mapProducts(page.nodes, data.shop?.currencyCode || conn.shop_currency);
  const counts = await upsertImported(env, businessId, "shopify", rows);
  const done = !page.pageInfo?.hasNextPage || !page.pageInfo?.endCursor;
  if (done) {
    await query(env, "update shopify_connections set last_import_at = now() where business_id = $1::uuid", [businessId]);
  }
  return {
    ...counts,
    products: (page.nodes || []).length,
    variants: rows.length,
    truncated, // products with more variants than PAGE_VARIANTS (the rest were not imported)
    next_cursor: done ? null : page.pageInfo.endCursor,
    done,
  };
}
