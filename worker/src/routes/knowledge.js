import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectMany, selectOne, insertOne, updateOne, deleteOne } from "../lib/db.js";
import { deleteObject, pathFromPublicUrl, isOwnedFileUrl } from "../lib/storage.js";
import { json, HttpError } from "../lib/http.js";

const WRITABLE_FIELDS = ["type", "question", "answer", "content", "enabled", "file_url", "source_url"];
const MAX_TEXT = 4000; // per text field — keeps prompts and storage bounded
const FILE_FOLDER = "knowledges"; // uploads use `${purpose}s/<business_id>/...`

// Validates client-supplied fields before they're written.
function validateFields(env, businessId, data) {
  if ("type" in data && !["faq", "instruction"].includes(data.type)) {
    throw new HttpError("type must be 'faq' or 'instruction'", 422);
  }
  for (const key of ["question", "answer", "content"]) {
    if (key in data && data[key] != null) {
      if (typeof data[key] !== "string" || data[key].length > MAX_TEXT) {
        throw new HttpError(`${key} must be text of at most ${MAX_TEXT} characters`, 422);
      }
    }
  }
  if ("source_url" in data && data.source_url != null && data.source_url !== "") {
    if (typeof data.source_url !== "string" || data.source_url.length > 500 || !/^https?:\/\//i.test(data.source_url)) {
      throw new HttpError("source_url must be a web address", 422);
    }
  }
  if ("enabled" in data && typeof data.enabled !== "boolean") {
    throw new HttpError("enabled must be true or false", 422);
  }
  // file_url must be empty or a file uploaded through BizMate into THIS
  // business's own folder — never an arbitrary external URL.
  if ("file_url" in data && data.file_url != null && data.file_url !== "") {
    if (typeof data.file_url !== "string" || !isOwnedFileUrl(env, data.file_url, FILE_FOLDER, businessId)) {
      throw new HttpError("file_url must be a file uploaded through BizMate", 422);
    }
  }
}

// GET /api/knowledge
export async function listKnowledge(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const items = await selectMany(env, "knowledge_items", { business_id: businessId }, { order: "created_at.desc" });
  return json(items);
}

// POST /api/knowledge
// { type: "faq", question, answer } or { type: "instruction", content }
export async function createKnowledge(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const body = await request.json().catch(() => ({}));
  if (!["faq", "instruction"].includes(body.type)) {
    throw new HttpError("type must be 'faq' or 'instruction'", 422);
  }
  if (body.type === "faq" && (!body.question?.trim() || !body.answer?.trim())) {
    throw new HttpError("FAQ items need both a question and an answer", 422);
  }
  if (body.type === "instruction" && !body.content?.trim()) {
    throw new HttpError("Instruction items need content", 422);
  }

  const data = { business_id: businessId, type: body.type };
  for (const key of WRITABLE_FIELDS) {
    if (key !== "type" && key in body) data[key] = body[key];
  }
  validateFields(env, businessId, data);

  const item = await insertOne(env, "knowledge_items", data);
  return json(item, 201);
}

// PATCH /api/knowledge/:id
export async function updateKnowledge(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const existing = await selectOne(env, "knowledge_items", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Knowledge item not found", 404);

  const body = await request.json().catch(() => ({}));
  const updates = { updated_at: new Date().toISOString() };
  for (const key of WRITABLE_FIELDS) {
    if (key in body) updates[key] = body[key];
  }
  validateFields(env, businessId, updates);

  const updated = await updateOne(env, "knowledge_items", { id: params.id, business_id: businessId }, updates);
  return json(updated);
}

// DELETE /api/knowledge/:id
export async function deleteKnowledge(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const existing = await selectOne(env, "knowledge_items", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Knowledge item not found", 404);

  await deleteOne(env, "knowledge_items", { id: params.id, business_id: businessId });

  // Best-effort cleanup of the attached file, only inside this business's folder.
  try {
    const path = pathFromPublicUrl(env, existing.file_url);
    if (path && path.startsWith(`${FILE_FOLDER}/${businessId}/`)) {
      await deleteObject(env, path);
    }
  } catch (err) {
    console.error("knowledge file cleanup failed", err);
  }

  return json({ deleted: true });
}
