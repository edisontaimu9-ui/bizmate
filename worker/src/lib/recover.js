import { query, updateOne } from "./db.js";
import { noteFailure, pushFailures } from "./webpush.js";

// Rows are claimed as 'sending' before the message goes out. If the Worker dies
// mid-tick the row stays on 'sending' forever. Every tick, rows stuck for more
// than STUCK_MINUTES are settled here, WITHOUT ever risking a double message:
//  - a template_sends row made after the claim says what happened:
//      accepted -> the message went out: mark sent (or move the sequence on)
//      failed   -> mark failed with Meta's reason
//      pending  -> unknown (Meta may or may not have it): mark failed, no resend
//  - no template_sends row -> nothing was sent: requeue, up to MAX_ATTEMPTS
//    claims in total (attempts is counted at claim time), then mark failed.
const STUCK_MINUTES = 15;
const MAX_ATTEMPTS = 3;
const PER_TABLE_LIMIT = 3;
const INTERRUPTED = "Interrupted while sending. Not retried so the contact does not get it twice. Check Recent sends.";

function lookup(col, alias, nameExpr, custExpr, procExpr) {
  return (
    "(SELECT t." + col + " FROM template_sends t WHERE t.business_id::text = " + alias + ".business_id::text " +
    "AND t.customer_id::text = " + custExpr + " AND t.template_name = " + nameExpr + " " +
    "AND t.created_at >= " + procExpr + " ORDER BY t.created_at DESC LIMIT 1)"
  );
}

const FIND_SQL =
  "(SELECT 'sched' AS kind, s.id::text AS id, s.business_id::text AS business_id, s.attempts::int AS attempts, " +
  "s.template_name AS name, NULL::text AS sequence_id, NULL::int AS position, " +
  lookup("status", "s", "s.template_name", "s.customer_id::text", "s.processed_at") + " AS send_status, " +
  lookup("error", "s", "s.template_name", "s.customer_id::text", "s.processed_at") + " AS send_error " +
  "FROM scheduled_sends s WHERE s.status = 'sending' AND s.processed_at < now() - interval '" + STUCK_MINUTES + " minutes' " +
  "ORDER BY s.processed_at LIMIT " + PER_TABLE_LIMIT + ") " +
  "UNION ALL " +
  "(SELECT 'drip' AS kind, e.id::text AS id, e.business_id::text AS business_id, e.attempts::int AS attempts, " +
  "st.template_name AS name, e.sequence_id::text AS sequence_id, e.next_position::int AS position, " +
  lookup("status", "e", "st.template_name", "e.customer_id::text", "e.processed_at") + " AS send_status, " +
  lookup("error", "e", "st.template_name", "e.customer_id::text", "e.processed_at") + " AS send_error " +
  "FROM drip_enrollments e LEFT JOIN drip_steps st ON st.sequence_id = e.sequence_id AND st.position = e.next_position " +
  "WHERE e.status = 'sending' AND e.processed_at < now() - interval '" + STUCK_MINUTES + " minutes' " +
  "ORDER BY e.processed_at LIMIT " + PER_TABLE_LIMIT + ")";

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

// deps.afterAccepted(steps, position) gives the enrollment patch after a sent step.
// Returns the number of rows settled. Never throws.
export async function recoverStuck(env, deps) {
  let rows;
  try {
    rows = await query(env, FIND_SQL, []);
  } catch (err) {
    console.error("recover: find failed", msg(err));
    return 0;
  }
  if (!rows.length) return 0;

  const failedSched = new Map();
  const failedSeq = new Map();
  let settled = 0;
  for (const r of rows) {
    try {
      const isDrip = r.kind === "drip";
      const attempts = Number(r.attempts) || 0;
      let patch;
      if (r.send_status === "accepted") {
        if (isDrip) {
          const steps = await query(env, "SELECT sequence_id, position, delay_minutes FROM drip_steps WHERE sequence_id = $1::uuid", [r.sequence_id]);
          patch = { ...deps.afterAccepted(steps, Number(r.position)), attempts: 0 };
        } else {
          patch = { status: "sent", detail: "Recovered: Meta had accepted it" };
        }
      } else if (r.send_status === "failed") {
        patch = { status: "failed", detail: String(r.send_error || "Send failed").slice(0, 300) };
      } else if (r.send_status) {
        patch = { status: "failed", detail: INTERRUPTED };
      } else if (attempts < MAX_ATTEMPTS) {
        const detail = `Requeued after an interruption (attempt ${attempts} of ${MAX_ATTEMPTS})`;
        patch = isDrip
          ? { status: "active", next_run_at: new Date().toISOString(), detail }
          : { status: "scheduled", detail };
      } else {
        patch = { status: "failed", detail: `Interrupted ${attempts} times, not retried` };
      }

      // Only settle it if it is still stuck (an overlapping tick may have done it).
      const done = await updateOne(env, isDrip ? "drip_enrollments" : "scheduled_sends", { id: r.id, status: "sending" }, patch);
      if (!done) continue;
      settled++;
      console.error("recover: settled", r.kind, r.id, "->", patch.status);
      if (patch.status === "failed") noteFailure(isDrip ? failedSeq : failedSched, r.business_id, isDrip ? null : r.name);
    } catch (err) {
      console.error("recover: row failed", msg(err));
    }
  }
  await pushFailures(env, failedSched, "sched", "Scheduled send", "/pages/templates.html");
  await pushFailures(env, failedSeq, "seq", "Sequence step", "/pages/sequences.html");
  return settled;
}
