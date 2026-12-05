import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { pushToBusiness } from "./webpush.js";
import { safeName, customerLabel } from "./phoneMask.js";
import { scopeClause } from "./assignment.js";
import { agentCoverage } from "./numberAccess.js";

export const MAX_ACTIVE_PER_CONVERSATION = 20;
const MAX_NOTE = 200;
const MAX_AHEAD_MS = 366 * 24 * 3600 * 1000;
const PAST_GRACE_MS = 5 * 60 * 1000;
const CLAIM_PER_TICK = 5; // keeps the tick inside the Workers Free subrequest limit
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkId(id, what) {
  if (!UUID_RE.test(String(id || ""))) throw new HttpError(`Invalid ${what} id`, 422);
}

async function requireConversation(env, businessId, conversationId) {
  checkId(conversationId, "conversation");
  const c = await selectOne(env, "conversations", { id: conversationId, business_id: businessId });
  if (!c) throw new HttpError("Conversation not found", 404);
  return c;
}

// dueAt arrives as an ISO time from the browser (it converts the local time).
export function cleanReminder(input, now = Date.now()) {
  const raw = String((input && input.dueAt) ?? "");
  const t = Date.parse(raw);
  if (!raw || Number.isNaN(t)) throw new HttpError("Pick a date and time for the reminder", 422);
  if (t < now - PAST_GRACE_MS) throw new HttpError("That time has already passed. Pick a later time.", 422);
  if (t > now + MAX_AHEAD_MS) throw new HttpError("Pick a time within the next year", 422);
  const note = String((input && input.note) ?? "").replace(/\s+/g, " ").trim();
  if (note.length > MAX_NOTE) throw new HttpError(`The note can be at most ${MAX_NOTE} characters`, 422);
  return { dueAt: new Date(t).toISOString(), note };
}

// Open reminders of one chat (waiting or already fired, not yet marked done), soonest first.
export async function listConversationReminders(env, businessId, conversationId) {
  await requireConversation(env, businessId, conversationId);
  return query(
    env,
    `select id, conversation_id, due_at, note, status, fired_at, created_at from conversation_reminders
     where business_id = $1 and conversation_id = $2 and status in ('pending','fired') order by due_at asc`,
    [businessId, conversationId]
  );
}

export async function addReminder(env, businessId, conversationId, authorUid, input) {
  await requireConversation(env, businessId, conversationId);
  const { dueAt, note } = cleanReminder(input);
  const open = await query(
    env,
    `select count(*)::int as n from conversation_reminders where business_id = $1 and conversation_id = $2 and status in ('pending','fired')`,
    [businessId, conversationId]
  );
  if (Number(open[0] && open[0].n) >= MAX_ACTIVE_PER_CONVERSATION) {
    throw new HttpError(`A chat can have at most ${MAX_ACTIVE_PER_CONVERSATION} open reminders. Mark some as done first.`, 409);
  }
  const rows = await query(
    env,
    `insert into conversation_reminders (business_id, conversation_id, created_by, due_at, note)
     values ($1, $2, $3, $4::timestamptz, $5) returning id, conversation_id, due_at, note, status, fired_at, created_at`,
    [businessId, conversationId, String(authorUid), dueAt, note]
  );
  return rows[0];
}

// Done (when it fired) and cancel (before it fires) are the same: status done.
export async function finishReminder(env, businessId, conversationId, reminderId) {
  await requireConversation(env, businessId, conversationId);
  checkId(reminderId, "reminder");
  const rows = await query(
    env,
    `update conversation_reminders set status = 'done', done_at = now()
     where id = $1 and business_id = $2 and conversation_id = $3 and status in ('pending','fired') returning id`,
    [reminderId, businessId, conversationId]
  );
  if (!rows.length) throw new HttpError("Reminder not found", 404);
  return { done: true };
}

// Everything due now across the business's chats, for the Conversations page.
// Based on the time, so it still shows if the push never arrived.
// An agent only gets reminders of chats they may see (their own or unassigned).
export async function listDueReminders(env, businessId, viewer = null) {
  const agent = viewer && viewer.role === "agent";
  // D3: a limited agent only gets reminders of the unassigned chats of their numbers (their own always).
  const cov = agent ? await agentCoverage(env, businessId, viewer.uid) : null;
  const values = [businessId];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const scope = agent ? `and ${scopeClause("agent", viewer.uid, "c", add, cov)}` : "";
  const rows = await query(
    env,
    `select r.id, r.conversation_id, r.due_at, r.note, r.status, cu.name as customer_name
     from conversation_reminders r
     join conversations c on c.id = r.conversation_id and c.business_id = r.business_id
     join customers cu on cu.id = c.customer_id and cu.business_id = c.business_id
     where r.business_id = $1 and r.status in ('pending','fired') and r.due_at <= now()
     ${scope}
     order by r.due_at asc limit 50`,
    values
  );
  return agent ? rows.map((r) => ({ ...r, customer_name: safeName(r.customer_name) })) : rows;
}

// Called every scheduler tick. Claims due reminders one time only (pending -> fired),
// then sends one push per business. Never throws.
export async function runDueReminders(env, push = pushToBusiness) {
  let claimed = [];
  try {
    claimed = await query(
      env,
      `with claimed as (
         update conversation_reminders set status = 'fired', fired_at = now()
         where id in (select id from conversation_reminders where status = 'pending' and due_at <= now()
                      order by due_at asc limit ${CLAIM_PER_TICK} for update skip locked)
         returning id, business_id, conversation_id, note)
       select cl.id, cl.business_id, cl.conversation_id, cl.note, cu.name as customer_name
       from claimed cl
       join conversations c on c.id = cl.conversation_id
       join customers cu on cu.id = c.customer_id`
    );
  } catch (err) {
    console.error("reminders: claim failed", err instanceof Error ? err.message : String(err));
    return 0;
  }
  const byBusiness = new Map();
  for (const r of claimed) {
    if (!byBusiness.has(r.business_id)) byBusiness.set(r.business_id, []);
    byBusiness.get(r.business_id).push(r);
  }
  for (const [businessId, list] of byBusiness) {
    try {
      if (list.length === 1) {
        const r = list[0];
        const who = customerLabel(r.customer_name, "", "a customer");
        await push(env, businessId, {
          body: `Follow up with ${who}${r.note ? `: ${r.note}` : "."}`,
          conversationId: r.conversation_id,
        });
      } else {
        await push(env, businessId, { body: `${list.length} follow-ups are due.`, tag: "reminders", url: "/pages/conversations.html", everyone: true });
      }
    } catch (err) {
      console.error("reminders: push failed", err instanceof Error ? err.message : String(err));
    }
  }
  return claimed.length;
}
