import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { shopifyStatus, connectShop, disconnectShop, importPage } from "../lib/shopify.js";

// F12. The access token is write-only: no route returns it.

// GET /api/shopify
export async function getShopify(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: MANAGER_UP });
  try {
    return json(await shopifyStatus(env, businessId));
  } catch (err) {
    console.error("shopify status failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Shopify import is not set up yet", 503);
  }
}

// POST /api/shopify/connect { shop_domain, token }   owner only (POST because the CORS list has no PUT)
export async function postShopifyConnect(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const body = await request.json().catch(() => ({}));
  return json(await connectShop(env, businessId, body.shop_domain, body.token));
}

// DELETE /api/shopify   owner only. Imported products stay in the list.
export async function deleteShopify(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  return json(await disconnectShop(env, businessId));
}

// POST /api/shopify/import { cursor? }   one page per call, the browser loops
export async function postShopifyImport(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: MANAGER_UP });
  const body = await request.json().catch(() => ({}));
  return json(await importPage(env, businessId, body.cursor));
}
