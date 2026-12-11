import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { wooStatus, connectStore, disconnectStore, importWooPage } from "../lib/woocommerce.js";

// F13. The consumer key and secret are write-only: no route returns them.

// GET /api/woocommerce
export async function getWoo(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: MANAGER_UP });
  try {
    return json(await wooStatus(env, businessId));
  } catch (err) {
    console.error("woocommerce status failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("WooCommerce import is not set up yet", 503);
  }
}

// POST /api/woocommerce/connect { store_url, consumer_key, consumer_secret }   owner only (POST because the CORS list has no PUT)
export async function postWooConnect(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const body = await request.json().catch(() => ({}));
  return json(await connectStore(env, businessId, body.store_url, body.consumer_key, body.consumer_secret));
}

// DELETE /api/woocommerce   owner only. Imported products stay in the list.
export async function deleteWoo(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  return json(await disconnectStore(env, businessId));
}

// POST /api/woocommerce/import { cursor? }   one page per call, the browser loops
export async function postWooImport(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: MANAGER_UP });
  const body = await request.json().catch(() => ({}));
  return json(await importWooPage(env, businessId, body.cursor));
}
