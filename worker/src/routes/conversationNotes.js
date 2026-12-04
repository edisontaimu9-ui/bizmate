import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, ANY_ROLE } from "../middleware/requireBusiness.js";
import { loadVisibleConversation } from "../lib/assignment.js";
import { json } from "../lib/http.js";
import { listNotes, addNote, deleteNote } from "../lib/conversationNotes.js";

// Same role rule as the chat itself: an agent cannot reach the notes of a chat assigned to someone else.
async function who(request, env, conversationId) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, ANY_ROLE);
  await loadVisibleConversation(env, { uid, role: m.role, businessId: m.businessId }, conversationId);
  return { uid, businessId: m.businessId };
}

// GET /api/conversations/:id/notes
export async function listNotesRoute(request, env, params) {
  const { businessId } = await who(request, env, params.id);
  return json(await listNotes(env, businessId, params.id));
}

// POST /api/conversations/:id/notes { body }
export async function addNoteRoute(request, env, params) {
  const { uid, businessId } = await who(request, env, params.id);
  const input = await request.json().catch(() => ({}));
  return json(await addNote(env, businessId, params.id, uid, input), 201);
}

// DELETE /api/conversations/:id/notes/:noteId
export async function deleteNoteRoute(request, env, params) {
  const { businessId } = await who(request, env, params.id);
  return json(await deleteNote(env, businessId, params.id, params.noteId));
}
