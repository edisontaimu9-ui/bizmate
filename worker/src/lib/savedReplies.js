import { selectMany, selectOne, insertOne, updateOne, deleteOne } from "./db.js";
import { HttpError } from "./http.js";

export const MAX_REPLIES = 100;
const MAX_TITLE = 60;
const MAX_BODY = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The reply box is a one line field, so line breaks become spaces here and what
// is saved is exactly what gets sent.
const oneLine = (s) => String(s).replace(/\s*[\r\n]+\s*/g, " ").replace(/[ \t]+/g, " ").trim();

export function cleanSavedReply(body, partial) {
  const data = {};
  if (!partial || "title" in body) {
    const title = oneLine(body.title ?? "");
    if (!title) throw new HttpError("Give the reply a short title", 422);
    if (title.length > MAX_TITLE) throw new HttpError(`The title can be at most ${MAX_TITLE} characters`, 422);
    data.title = title;
  }
  if (!partial || "body" in body) {
    const text = oneLine(body.body ?? "");
    if (!text) throw new HttpError("Write the reply text", 422);
    if (text.length > MAX_BODY) throw new HttpError(`The reply can be at most ${MAX_BODY} characters`, 422);
    data.body = text;
  }
  return data;
}

function checkId(id) {
  if (!UUID_RE.test(String(id || ""))) throw new HttpError("Invalid reply id", 422);
}

function sameTitle(rows, title, exceptId) {
  const t = title.toLowerCase();
  return rows.some((r) => r.id !== exceptId && String(r.title).toLowerCase() === t);
}

export async function listSavedReplies(env, businessId) {
  return selectMany(env, "saved_replies", { business_id: businessId }, { order: "title.asc" });
}

export async function createSavedReply(env, businessId, input) {
  const data = cleanSavedReply(input || {}, false);
  const existing = await selectMany(env, "saved_replies", { business_id: businessId });
  if (existing.length >= MAX_REPLIES) throw new HttpError(`You can save at most ${MAX_REPLIES} replies. Delete one first.`, 409);
  if (sameTitle(existing, data.title, null)) throw new HttpError("A saved reply with this title already exists", 409);
  return insertOne(env, "saved_replies", { business_id: businessId, ...data });
}

export async function updateSavedReply(env, businessId, id, input) {
  checkId(id);
  const current = await selectOne(env, "saved_replies", { id, business_id: businessId });
  if (!current) throw new HttpError("Saved reply not found", 404);
  const data = cleanSavedReply(input || {}, true);
  if (data.title) {
    const existing = await selectMany(env, "saved_replies", { business_id: businessId });
    if (sameTitle(existing, data.title, id)) throw new HttpError("A saved reply with this title already exists", 409);
  }
  return updateOne(env, "saved_replies", { id, business_id: businessId }, { ...data, updated_at: new Date().toISOString() });
}

export async function deleteSavedReply(env, businessId, id) {
  checkId(id);
  const current = await selectOne(env, "saved_replies", { id, business_id: businessId });
  if (!current) throw new HttpError("Saved reply not found", 404);
  await deleteOne(env, "saved_replies", { id, business_id: businessId });
  return { deleted: true };
}
