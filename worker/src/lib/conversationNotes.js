import { selectMany, selectOne, insertOne, deleteOne, query } from "./db.js";
import { HttpError } from "./http.js";
import { mentionableMembers, cleanMentions, decorateNotes } from "./collab.js";
import { pushToBusiness } from "./webpush.js";
import { personName } from "./assignment.js";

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
  const rows = await selectMany(
    env,
    "conversation_notes",
    { business_id: businessId, conversation_id: conversationId },
    { order: "created_at.desc" }
  );
  return decorateNotes(env, rows);
}

// E12: people the author can @mention on this chat (everyone who can open it, except the author).
export async function listMentionable(env, businessId, conversationId, actorUid) {
  const chat = await requireConversation(env, businessId, conversationId);
  return mentionableMembers(env, businessId, chat, actorUid);
}

// input: { body, mentions?: [uid] }. Mentioned people get a push that says who mentioned them and
// opens the chat. The push carries no customer data and no note text.
export async function addNote(env, businessId, conversationId, authorUid, input) {
  const chat = await requireConversation(env, businessId, conversationId);
  const body = cleanNote(input);
  const existing = await selectMany(env, "conversation_notes", { business_id: businessId, conversation_id: conversationId });
  if (existing.length >= MAX_NOTES_PER_CONVERSATION) {
    throw new HttpError(`A conversation can have at most ${MAX_NOTES_PER_CONVERSATION} notes. Delete an old one first.`, 409);
  }
  let mentions = [];
  if (input && Array.isArray(input.mentions) && input.mentions.length) {
    mentions = cleanMentions(input.mentions, await mentionableMembers(env, businessId, chat, authorUid));
  }
  const row = { business_id: businessId, conversation_id: conversationId, author_uid: String(authorUid), body };
  let saved;
  if (mentions.length) {
    try {
      saved = await insertOne(env, "conversation_notes", { ...row, mentions });
    } catch (err) {
      // The mentions column comes from the E12 SQL. Without it the note is still saved, just without mentions.
      console.error("note saved without mentions (column missing?):", err instanceof Error ? err.message : String(err));
      mentions = [];
      saved = await insertOne(env, "conversation_notes", row);
    }
  } else {
    saved = await insertOne(env, "conversation_notes", row);
  }
  let notified = 0;
  if (mentions.length) {
    let who = "A teammate";
    try {
      const u = await query(env, "select display_name, email from users where id = $1", [String(authorUid)]);
      if (u.length) who = personName(u[0].display_name, u[0].email);
    } catch (err) {}
    for (const uid of mentions) {
      const r = await pushToBusiness(env, businessId, { toUid: uid, conversationId, mention: true, body: `${who} mentioned you in a note.` });
      if (r.sent > 0) notified++;
    }
  }
  const [decorated] = await decorateNotes(env, [{ ...saved, mentions }]);
  return { ...decorated, notified };
}

export async function deleteNote(env, businessId, conversationId, noteId) {
  await requireConversation(env, businessId, conversationId);
  checkId(noteId, "note");
  const n = await selectOne(env, "conversation_notes", { id: noteId, business_id: businessId, conversation_id: conversationId });
  if (!n) throw new HttpError("Note not found", 404);
  await deleteOne(env, "conversation_notes", { id: noteId, business_id: businessId, conversation_id: conversationId });
  return { deleted: true };
}
