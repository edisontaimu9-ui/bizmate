import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectMany, selectOne, insertOne, updateOne, deleteOne } from "../lib/db.js";
import { deleteObject, pathFromPublicUrl, isOwnedFileUrl } from "../lib/storage.js";
import { json, HttpError } from "../lib/http.js";
import { cleanStockFields } from "../lib/orders.js";

const WRITABLE_FIELDS = [
  "type", "name", "description", "price", "currency",
  "category", "availability", "enabled", "image_url",
];

// image_url must be empty or a photo uploaded through BizMate into THIS
// business's own folder — never an arbitrary external URL.
function assertOwnImageUrl(env, businessId, url) {
  if (url == null || url === "") return;
  if (typeof url !== "string" || !isOwnedFileUrl(env, url, "products", businessId)) {
    throw new HttpError("image_url must be a photo uploaded through BizMate", 422);
  }
}

// GET /api/products
export async function listProducts(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const products = await selectMany(env, "products", { business_id: businessId }, { order: "created_at.desc" });
  return json(products);
}

// POST /api/products
export async function createProduct(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const body = await request.json().catch(() => ({}));
  if (!body.name || !body.name.trim()) throw new HttpError("Product name is required", 422);

  const data = { business_id: businessId, name: body.name.trim() };
  for (const key of WRITABLE_FIELDS) {
    if (key !== "name" && key in body) data[key] = body[key];
  }
  Object.assign(data, cleanStockFields(body)); // F1: stock_qty and sku

  if ("image_url" in data) assertOwnImageUrl(env, businessId, data.image_url);

  const product = await insertOne(env, "products", data);
  return json(product, 201);
}

// PATCH /api/products/:id
export async function updateProduct(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  // Confirm the product belongs to this business before allowing the edit —
  // never trust the :id alone.
  const existing = await selectOne(env, "products", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Product not found", 404);

  const body = await request.json().catch(() => ({}));
  const updates = { updated_at: new Date().toISOString() };
  for (const key of WRITABLE_FIELDS) {
    if (key in body) updates[key] = body[key];
  }
  Object.assign(updates, cleanStockFields(body)); // F1: stock_qty and sku

  if ("image_url" in updates) assertOwnImageUrl(env, businessId, updates.image_url);

  const updated = await updateOne(env, "products", { id: params.id, business_id: businessId }, updates);
  return json(updated);
}

// DELETE /api/products/:id
export async function deleteProduct(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const existing = await selectOne(env, "products", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Product not found", 404);

  await deleteOne(env, "products", { id: params.id, business_id: businessId });

  // Best-effort cleanup of the photo. image_url is client-writable, so only
  // delete if it points inside THIS business's folder (tenant isolation).
  try {
    const path = pathFromPublicUrl(env, existing.image_url);
    if (path && path.startsWith(`products/${businessId}/`)) {
      await deleteObject(env, path);
    }
  } catch (err) {
    console.error("photo cleanup failed", err);
  }

  return json({ deleted: true });
}
