import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, ANY_ROLE } from "../middleware/requireBusiness.js";
import { loadVisibleConversation } from "../lib/assignment.js";
import { json } from "../lib/http.js";
import { listConversationReminders, addReminder, finishReminder, listDueReminders } from "../lib/reminders.js";

// With a conversation id, the chat must be one this person may see (agents: their own or unassigned).
async function who(request, env, conversationId = null) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, ANY_ROLE);
  const actor = { uid, role: m.role, businessId: m.businessId };
  if (conversationId) await loadVisibleConversation(env, actor, conversationId);
  return { uid, role: m.role, businessId: m.businessId };
}

// GET /api/conversations/:id/reminders
export async function listRemindersRoute(request, env, params) {
  const { businessId } = await who(request, env, params.id);
  return json(await listConversationReminders(env, businessId, params.id));
}

// POST /api/conversations/:id/reminders { dueAt (ISO time), note? }
export async function addReminderRoute(request, env, params) {
  const { uid, businessId } = await who(request, env, params.id);
  const input = await request.json().catch(() => ({}));
  return json(await addReminder(env, businessId, params.id, uid, input), 201);
}

// POST /api/conversations/:id/reminders/:rid/done
export async function finishReminderRoute(request, env, params) {
  const { businessId } = await who(request, env, params.id);
  return json(await finishReminder(env, businessId, params.id, params.rid));
}

// GET /api/reminders/due
export async function listDueRemindersRoute(request, env) {
  const { uid, role, businessId } = await who(request, env);
  return json(await listDueReminders(env, businessId, { uid, role }));
}
