import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, ANY_ROLE } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { listNotes, addNote, deleteNote } from "../lib/conversationNotes.js";

// GET /api/conversations/:id/notes
export async function listNotesRoute(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: ANY_ROLE });
  return json(await listNotes(env, businessId, params.id));
}

// POST /api/conversations/:id/notes { body }
export async function addNoteRoute(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: ANY_ROLE });
  const input = await request.json().catch(() => ({}));
  return json(await addNote(env, businessId, params.id, uid, input), 201);
}

// DELETE /api/conversations/:id/notes/:noteId
export async function deleteNoteRoute(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: ANY_ROLE });
  return json(await deleteNote(env, businessId, params.id, params.noteId));
}
