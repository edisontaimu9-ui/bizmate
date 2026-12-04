import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, ANY_ROLE } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { listConversationReminders, addReminder, finishReminder, listDueReminders } from "../lib/reminders.js";

async function who(request, env) {
  const { uid } = await requireAuth(request, env);
  return { uid, businessId: await requireBusiness(env, uid, { roles: ANY_ROLE }) };
}

// GET /api/conversations/:id/reminders
export async function listRemindersRoute(request, env, params) {
  const { businessId } = await who(request, env);
  return json(await listConversationReminders(env, businessId, params.id));
}

// POST /api/conversations/:id/reminders { dueAt (ISO time), note? }
export async function addReminderRoute(request, env, params) {
  const { uid, businessId } = await who(request, env);
  const input = await request.json().catch(() => ({}));
  return json(await addReminder(env, businessId, params.id, uid, input), 201);
}

// POST /api/conversations/:id/reminders/:rid/done
export async function finishReminderRoute(request, env, params) {
  const { businessId } = await who(request, env);
  return json(await finishReminder(env, businessId, params.id, params.rid));
}

// GET /api/reminders/due
export async function listDueRemindersRoute(request, env) {
  const { businessId } = await who(request, env);
  return json(await listDueReminders(env, businessId));
}
