import { selectMany, selectOne, insertOne, deleteOne } from "./db.js";
import { HttpError } from "./http.js";

export const MAX_NOTES_PER_CONVERSATION = 200;
const MAX_NOTE = 2000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkId(id, what) {
  if (!UUID_RE.test(String(id || ""))) throw new HttpError(`Invalid ${what} id`, 422);
}

// Notes are staff only. They live in their own table and are never part of the
// messages that get sent to the customer.
async function requireConversation(env, businessId, conversationId) {
  checkId(conversationId, "conversation");
  const c = await selectOne(env, "conversations", { id: conversationId, business_id: businessId });
  if (!c) throw new HttpError("Conversation not found", 404);
  return c;
}

export function cleanNote(input) {
  const text = String((input && input.body) ?? "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new HttpError("Write the note first", 422);
  if (text.length > MAX_NOTE) throw new HttpError(`A note can be at most ${MAX_NOTE} characters`, 422);
  return text;
}

export async function listNotes(env, businessId, conversationId) {
  await requireConversation(env, businessId, conversationId);
  return selectMany(
    env,
    "conversation_notes",
    { business_id: businessId, conversation_id: conversationId },
    { order: "created_at.desc" }
  );
}

export async function addNote(env, businessId, conversationId, authorUid, input) {
  await requireConversation(env, businessId, conversationId);
  const body = cleanNote(input);
  const existing = await selectMany(env, "conversation_notes", { business_id: businessId, conversation_id: conversationId });
  if (existing.length >= MAX_NOTES_PER_CONVERSATION) {
    throw new HttpError(`A conversation can have at most ${MAX_NOTES_PER_CONVERSATION} notes. Delete an old one first.`, 409);
  }
  return insertOne(env, "conversation_notes", {
    business_id: businessId,
    conversation_id: conversationId,
    author_uid: String(authorUid),
    body,
  });
}

export async function deleteNote(env, businessId, conversationId, noteId) {
  await requireConversation(env, businessId, conversationId);
  checkId(noteId, "note");
  const n = await selectOne(env, "conversation_notes", { id: noteId, business_id: businessId, conversation_id: conversationId });
  if (!n) throw new HttpError("Note not found", 404);
  await deleteOne(env, "conversation_notes", { id: noteId, business_id: businessId, conversation_id: conversationId });
  return { deleted: true };
}
