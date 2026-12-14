// J10: how one automation run result is counted. Results are the short strings automations.js writes:
// "Done", "No change", "Skipped: <why>", "Not sent: <why>", "Failed".
export const OUTCOMES = ["done", "no_change", "skipped", "failed"];

export function classify(result) {
  const s = String(result || "").trim();
  if (s === "Done") return { outcome: "done", reason: "" };
  if (s === "No change") return { outcome: "no_change", reason: "" };
  if (/^Skipped/i.test(s)) return { outcome: "skipped", reason: s.replace(/^Skipped:?\s*/i, "").slice(0, 100) || "No reason recorded" };
  if (/^Not sent/i.test(s)) return { outcome: "failed", reason: s.replace(/^Not sent:?\s*/i, "").slice(0, 100) || "Not sent" };
  return { outcome: "failed", reason: s && s !== "Failed" ? s.slice(0, 100) : "Something went wrong" };
}

// One statement: the run log row, the daily count, and the removal of counts older than 400 days.
export const RUN_AND_COUNT_SQL =
  "with l as (insert into automation_runs (business_id, rule_id, customer_id, result) values ($1::uuid, $2::uuid, $3::uuid, $4::text) returning 1), " +
  "d as (insert into automation_daily (rule_id, business_id, day, outcome, reason, n) select $2::uuid, $1::uuid, (now() at time zone 'Africa/Blantyre')::date, $5::text, $6::text, 1 " +
  "on conflict (rule_id, day, outcome, reason) do update set n = automation_daily.n + 1 returning 1) " +
  "delete from automation_daily where business_id = $1::uuid and day < (now() at time zone 'Africa/Blantyre')::date - 400";

export const KEYWORD_HIT_SQL =
  "with u as (update keyword_rules set hits = hits + 1 where id = $1::uuid returning id, business_id) " +
  "insert into keyword_hits_daily (rule_id, business_id, day, n) select id, business_id, (now() at time zone 'Africa/Blantyre')::date, 1 from u " +
  "on conflict (rule_id, day) do update set n = keyword_hits_daily.n + 1";
