import { query, selectOne } from "./db.js";
import { encryptSecret, decryptSecret } from "./credentials.js";
import { HttpError } from "./http.js";
import { upsertImported } from "./shopify.js";

// F13 WooCommerce product import, slice 1. Same rules as F12 (lib/shopify.js):
// one way, run by the owner, stock copied only when a product is first created.
// products.import_source = 'woocommerce', import_ref = product id or variation id.

export const PAGE_PRODUCTS = 10; // at most 1 + 10 calls to the shop per request
export const PAGE_VARIANTS = 20;

const KEY_RE = /^ck_[A-Za-z0-9]{20,100}$/;
const SECRET_RE = /^cs_[A-Za-z0-9]{20,100}$/;
export const wooKeysContext = (businessId) => `${businessId}:woo_keys`;

// The keys are sent to this address, so only a normal public https site is accepted:
// no IP addresses, ports, logins or local names. A subfolder install is allowed.
export function cleanStoreUrl(input) {
  let s = String(input ?? "").trim();
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { u = null; }
  const ok = u && u.protocol === "https:" && !u.port && !u.username && !u.password &&
    /^([a-z0-9-]+\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/.test(u.hostname) &&
    !/\.(local|localhost|internal|lan|home|arpa)$/.test(u.hostname) && u.href.length <= 200;
  if (!ok) throw new HttpError("Enter your shop's web address, like https://myshop.com", 422);
  const path = u.pathname.replace(/\/(wp-admin|wp-json)(\/.*)?$/, "").replace(/\/+$/, "");
  return `https://${u.hostname}${path}`;
}

export function cleanKeys(keyInput, secretInput) {
  const key = String(keyInput ?? "").trim();
  const secret = String(secretInput ?? "").trim();
  if (!KEY_RE.test(key) || !SECRET_RE.test(secret)) {
    throw new HttpError("Copy the Consumer key (starts with ck_) and Consumer secret (starts with cs_) again.", 422);
  }
  return { key, secret };
}

export function cleanPage(input) {
  if (input === undefined || input === null || input === "") return 1;
  if (!/^[1-9]\d{0,3}$/.test(String(input))) throw new HttpError("Bad import position", 422);
  return Number(input);
}

export async function wooGet(store, keys, path) {
  let res;
  try {
    res = await fetch(`${store}/wp-json/wc/v3/${path}`, {
      redirect: "manual", // never forward the keys to another address
      headers: { Authorization: `Basic ${btoa(`${keys.key}:${keys.secret}`)}`, Accept: "application/json", "User-Agent": "BizMate" },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError("Could not reach your shop. Check the address and try again.", 502);
  }
  const s = res.status;
  if (s >= 300 && s < 400) throw new HttpError("Your shop redirected us. Use the exact address your shop opens on (check www).", 502);
  if (s === 401 || s === 403) throw new HttpError("Your shop refused the keys. Create a Read key for an Administrator or Shop Manager. If it still fails, your host may be removing the Authorization header.", 502);
  if (s === 404) throw new HttpError("No WooCommerce API at that address. Check the address and that permalinks are not set to Plain.", 502);
  if (s === 429) throw new HttpError("Your shop asked us to slow down. Wait a few seconds and press Continue.", 429);
  const body = res.ok ? await res.json().catch(() => null) : null;
  if (!body) throw new HttpError(`Your shop answered with an error (${s}).`, 502);
  return { body, totalPages: Number(res.headers.get("x-wp-totalpages")) || 1 };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
// WooCommerce sends HTML in names and descriptions.
export function plain(v, max) {
  return String(v ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    })
    .replace(/\s+/g, " ").trim().slice(0, max);
}

const httpsUrl = (u) => (typeof u === "string" && /^https:\/\/\S+$/.test(u) && u.length <= 1000 ? u : null);

// One product (or one of its variations) -> one row for upsertImported. Pure.
export function toRow(p, v, currency) {
  const item = v || p;
  const options = v ? (v.attributes || []).map((a) => plain(a.option, 40)).filter(Boolean).join(" / ") : "";
  const suffix = options ? ` (${options.slice(0, 80)})` : "";
  const base = plain(p.name, 120 - suffix.length);
  if (!item.id || !base) return null;
  const price = item.price === "" || item.price === null || item.price === undefined ? NaN : Number(item.price);
  // "parent" means all variations share one stock number: copying it to each
  // would multiply the stock, so those are left uncounted.
  const qty = item.manage_stock === true && item.stock_quantity !== null && item.stock_quantity !== undefined ? Number(item.stock_quantity) : NaN;
  return {
    ref: String(item.id),
    name: base + suffix,
    description: plain(p.short_description || p.description, 600),
    category: plain(p.categories?.[0]?.name, 60),
    price: Number.isFinite(price) && price >= 0 && price < 1e10 ? Math.round(price * 100) / 100 : null,
    currency: currency || null,
    image_url: httpsUrl(v?.image?.src) || httpsUrl(p.images?.[0]?.src),
    sku: plain(item.sku, 60),
    stock_qty: Number.isFinite(qty) ? Math.min(1000000, Math.max(0, Math.trunc(qty))) : null,
    availability: item.stock_status === "outofstock" ? "unavailable" : "available",
  };
}

// Photos from the shop itself, or WordPress's image CDN for it.
export function photoPrefixes(store) {
  const host = new URL(store).hostname;
  return [`https://${host}/`, ...[0, 1, 2].map((n) => `https://i${n}.wp.com/${host}/`)];
}

export async function wooStatus(env, businessId) {
  const c = await selectOne(env, "woo_connections", { business_id: businessId });
  if (!c) return { connected: false };
  return { connected: true, store_url: c.store_url, currency: c.currency, last_import_at: c.last_import_at };
}

// Checked against the shop first; nothing is saved if the shop says no.
export async function connectStore(env, businessId, urlInput, keyInput, secretInput) {
  const store = cleanStoreUrl(urlInput);
  const keys = cleanKeys(keyInput, secretInput);
  await wooGet(store, keys, "products?per_page=1");
  const { body } = await wooGet(store, keys, "data/currencies/current");
  const enc = await encryptSecret(env, JSON.stringify(keys), wooKeysContext(businessId));
  await query(
    env,
    "insert into woo_connections (business_id, store_url, currency, keys_enc) values ($1::uuid, $2, $3, $4) " +
      "on conflict (business_id) do update set store_url = excluded.store_url, currency = excluded.currency, keys_enc = excluded.keys_enc, connected_at = now(), last_import_at = case when woo_connections.store_url = excluded.store_url then woo_connections.last_import_at else null end",
    [businessId, store, plain(body.code, 6), enc]
  );
  return wooStatus(env, businessId);
}

export async function disconnectStore(env, businessId) {
  await query(env, "delete from woo_connections where business_id = $1::uuid", [businessId]);
  return { connected: false };
}

// One page of products per call; the browser loops on next_cursor.
export async function importWooPage(env, businessId, cursorInput) {
  const page = cleanPage(cursorInput);
  const conn = await selectOne(env, "woo_connections", { business_id: businessId });
  if (!conn) throw new HttpError("Connect your WooCommerce shop first.", 409);
  let keys;
  try {
    keys = JSON.parse(await decryptSecret(env, conn.keys_enc, wooKeysContext(businessId)));
  } catch {
    throw new HttpError("The saved keys could not be read. Disconnect and connect again.", 409);
  }
  const { body, totalPages } = await wooGet(conn.store_url, keys, `products?status=publish&orderby=id&order=asc&per_page=${PAGE_PRODUCTS}&page=${page}`);
  if (!Array.isArray(body)) throw new HttpError("Your shop sent an unexpected answer.", 502);
  const rows = [];
  let truncated = 0;
  let skipped = 0;
  for (const p of body) {
    if (p.type === "variable") {
      const r = await wooGet(conn.store_url, keys, `products/${Number(p.id)}/variations?status=publish&per_page=${PAGE_VARIANTS}`);
      if (r.totalPages > 1) truncated++;
      for (const v of Array.isArray(r.body) ? r.body : []) rows.push(toRow(p, v, conn.currency));
    } else if (p.type === "simple") {
      rows.push(toRow(p, null, conn.currency));
    } else {
      skipped++; // grouped and external (affiliate) products cannot be ordered here
    }
  }
  const found = rows.filter(Boolean);
  const counts = await upsertImported(env, businessId, "woocommerce", found, photoPrefixes(conn.store_url));
  const done = page >= totalPages || !body.length;
  if (done) await query(env, "update woo_connections set last_import_at = now() where business_id = $1::uuid", [businessId]);
  return { ...counts, products: body.length, variants: found.length, truncated, skipped, next_cursor: done ? null : String(page + 1), done };
}
