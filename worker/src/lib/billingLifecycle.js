import { query } from "./db.js";
import { ownerNote } from "./billing.js";
import { sendOwnerNotice } from "./ownerRelay.js";
import { pauseStaffOverLimit } from "./planLimits.js";

// G4: what happens when a plan period ends. Runs from the scheduler tick.
//
// Owner rules (G0): an unpaid plan drops to Free. A paid plan gets GRACE_DAYS of grace, a trial gets none.
// There is no automatic suspension (suspended is only ever set by hand). Nothing is deleted. Paying at any
// time reactivates at once (the G3 activation statement takes any status except suspended).
// Reminders go to the owner 7, 3 and 1 days before the end, once each, then once when grace starts and
// once when the business moves to Free. Dates stay as they were when a business drops to Free.

export const GRACE_DAYS = 3;
const FREE_PLAN = `(SELECT id FROM subscription_plans WHERE code = 'free')`;
const MAX_NOTICES_PER_TICK = 2;
const DROPPED_NOTICE_DAYS = 14;

// Each statement only moves a row that is due and is safe to run again and again. Order matters:
// a long overdue active plan goes straight to Free, then the rest of the overdue ones to grace.
export async function applyLifecycle(env) {
  const out = { toFree: 0, toGrace: 0 };
  const free = async (where) => {
    const rows = await query(
      env,
      `UPDATE subscriptions s SET plan_id = ${FREE_PLAN}, status = 'free', grace_period_end = NULL, updated_at = now()
       WHERE ${where} RETURNING s.business_id`
    );
    out.toFree += rows.length;
  };
  await free(`s.status = 'grace' AND s.grace_period_end <= now()`);
  await free(`s.status = 'active' AND s.current_period_end + interval '${GRACE_DAYS} days' <= now()`);
  await free(`s.status = 'trial' AND s.current_period_end <= now()`);
  const graced = await query(
    env,
    `UPDATE subscriptions s SET status = 'grace', grace_period_end = s.current_period_end + interval '${GRACE_DAYS} days', updated_at = now()
     WHERE s.status = 'active' AND s.current_period_end <= now() RETURNING s.business_id`
  );
  out.toGrace = graced.length;
  return out;
}

const day = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" });

export function noticeText(n) {
  const trial = n.status === "trial";
  const what = trial ? `free trial of ${n.plan_name}` : `${n.plan_name} plan`;
  const when = { r7: "in 7 days", r3: "in 3 days", r1: "tomorrow" }[n.kind];
  if (when) return `Your ${what} ends ${when} (${day(n.period_end)}). Open Plan and billing to ${trial ? "choose a plan" : "renew"} so your features stay on.`;
  if (n.kind === "grace") return `Your ${n.plan_name} plan payment was due on ${day(n.period_end)}. Pay by ${day(n.grace_period_end)} to keep it. After that your business moves to the Free plan. Your data is kept.`;
  if (n.kind === "dropped") return "Your business moved to the Free plan. Your data is kept. Open Plan and billing to choose a plan and switch your features back on.";
  return "";
}

// Push (owner devices only) and a WhatsApp line to the owner's number. Never throws.
async function deliverToOwner(env, businessId, kind, text) {
  await ownerNote(env, businessId, text, `billing-${kind}`);
  await sendOwnerNotice(env, businessId, "BizMate billing", text);
}

// One notice at most once per business, kind and period end (unique row, claimed before sending, so a retry
// or two ticks at once cannot send twice). Newest stage only: a business first seen 20 hours before the end
// gets the 1 day reminder, not the 7 and 3 day ones.
export async function sendDueNotices(env, { limit = MAX_NOTICES_PER_TICK, deliver = deliverToOwner } = {}) {
  const due = await query(
    env,
    `SELECT * FROM (
       SELECT s.business_id, s.status, s.current_period_end AS period_end, s.grace_period_end, p.name AS plan_name,
         CASE WHEN s.status = 'grace' THEN 'grace'
              WHEN s.status = 'free' THEN 'dropped'
              WHEN s.current_period_end <= now() + interval '1 day' THEN 'r1'
              WHEN s.current_period_end <= now() + interval '3 days' THEN 'r3'
              ELSE 'r7' END AS kind
       FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
       WHERE s.current_period_end IS NOT NULL AND (
         (s.status IN ('trial', 'active') AND s.current_period_end > now() AND s.current_period_end <= now() + interval '7 days')
         OR s.status = 'grace'
         OR (s.status = 'free' AND s.current_period_end > now() - interval '${DROPPED_NOTICE_DAYS} days')
       )
     ) x
     WHERE NOT EXISTS (SELECT 1 FROM subscription_notices n WHERE n.business_id = x.business_id AND n.period_end = x.period_end AND n.kind = x.kind)
     ORDER BY x.period_end ASC LIMIT ${Math.max(1, Math.min(5, Number(limit) || MAX_NOTICES_PER_TICK))}`
  );
  let sent = 0;
  for (const n of due) {
    const claimed = await query(
      env,
      `INSERT INTO subscription_notices (business_id, kind, period_end) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [n.business_id, n.kind, n.period_end]
    );
    if (!claimed[0]) continue;
    try {
      await deliver(env, n.business_id, n.kind, noticeText(n));
    } catch (err) {
      console.error("billing notice failed", err instanceof Error ? err.message : String(err));
    }
    sent++;
  }
  return sent;
}

// The scheduler tick entry. Never throws.
// opts.notices false: only move plans (cheap), leave the reminders for a tick with spare budget.
export async function runBillingSweep(env, opts = {}) {
  try {
    await applyLifecycle(env);
    try {
      await pauseStaffOverLimit(env); // G4b-2: one statement
    } catch (err) {
      console.error("staff pause failed", err instanceof Error ? err.message : String(err));
    }
    if (opts.notices !== false) await sendDueNotices(env, opts);
  } catch (err) {
    console.error("billing sweep failed", err instanceof Error ? err.message : String(err));
  }
}
