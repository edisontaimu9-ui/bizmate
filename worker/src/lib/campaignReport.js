import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";

// J6: campaign report per scheduled batch and per drip sequence, with failure reasons.
// Counts only: no message text, no names, no phone numbers.
// - Sources: template_sends (one row per message, with batch_id or sequence_id + sequence_step from J6 on),
//   scheduled_sends (one row per contact of a batch), drip_enrollments (one row per contact in a sequence).
// - Message counts use the same rules as the Templates analytics page: sent = Meta accepted it (has a
//   message id), delivered = delivered or read, read = read receipt (contacts with receipts off never
//   count), replied = the contact wrote within 3 days (time window match), failed = send or delivery failed.
// - BATCHES: batches whose first send time (run_at) is inside the range, including ones still waiting.
//   Their message counts are all time, so a reply that arrives later still counts. "Not sent" counts
//   contacts BizMate never sent to (failed, skipped, cancelled). A batch with accepted sends but no
//   message rows was sent before J6 and shows as not tracked.
// - SEQUENCES: "Enrolled" counts people enrolled in the range. Message counts per step are sends made in
//   the range. A person can be enrolled before the range and still get a step inside it.
// - REASONS: "Not sent" = BizMate did not send (consent, duplicate, template changed, Meta refused at once).
//   "Delivery failed" = Meta accepted it and later reported it undelivered. "Stopped" = a sequence ended for
//   a reason other than the contact replying. Not sent counts contacts, delivery counts messages. Digits in
//   a reason that look like a phone number are hidden.
// - Sends that belong to neither (single manual sends, order messages, follow-ups, your own system, and
//   everything before J6) are counted as "not assigned" so the totals add up.
// - Days are Malawi days.

const MAX_BATCHES = 30;
const MAX_SEQUENCES = 20;
const MAX_STEPS = 20;
const MAX_REASONS = 12;
const n = (v) => Number(v) || 0;

const COUNTS =
  "count(*)::int as total, " +
  "count(*) filter (where wamid is not null)::int as sent, " +
  "count(*) filter (where delivered_at is not null or read_at is not null)::int as delivered, " +
  "count(*) filter (where read_at is not null)::int as read_n, " +
  "count(*) filter (where replied_at is not null)::int as replied, " +
  "count(*) filter (where status = 'failed')::int as failed";

export const ORIGIN_SQL =
  "select case when batch_id is not null then 'batch' when sequence_id is not null then 'sequence' else 'other' end as origin, " +
  COUNTS + " from template_sends where business_id = $1::uuid and created_at >= $2::timestamptz group by 1";

export const SINCE_SQL =
  "select to_char(min(created_at) at time zone 'Africa/Blantyre', 'YYYY-MM-DD') as since from template_sends " +
  "where business_id = $1::uuid and (batch_id is not null or sequence_id is not null)";

export const BATCHES_SQL =
  "select batch_id, max(template_name) as template_name, min(run_at) as run_at, count(*)::int as contacts, " +
  "count(*) filter (where status in ('scheduled', 'sending'))::int as waiting, " +
  "count(*) filter (where status = 'sent')::int as accepted, " +
  "count(*) filter (where status = 'failed')::int as failed, " +
  "count(*) filter (where status = 'skipped')::int as skipped, " +
  "count(*) filter (where status = 'cancelled')::int as cancelled " +
  "from scheduled_sends where business_id = $1::text group by batch_id " +
  "having min(run_at) >= $2::timestamptz order by min(run_at) desc, batch_id limit " + MAX_BATCHES;

export const BATCH_SENDS_SQL =
  "select batch_id, " + COUNTS + " from template_sends where business_id = $1::uuid and batch_id = any($2::text[]) group by batch_id";

export const BATCH_REASONS_SQL =
  "select batch_id, left(coalesce(nullif(trim(detail), ''), ''), 300) as reason, count(*)::int as n from scheduled_sends " +
  "where business_id = $1::text and batch_id = any($2::text[]) and status in ('failed', 'skipped') group by 1, 2 order by 3 desc limit 300";

export const SEQUENCES_SQL =
  "select e.sequence_id::text as id, max(q.name) as name, coalesce(bool_or(q.active), false) as active, count(*)::int as enrolled, " +
  "count(*) filter (where e.status in ('active', 'sending'))::int as going, " +
  "count(*) filter (where e.status = 'completed')::int as completed, " +
  "count(*) filter (where e.status = 'stopped' and e.detail = 'Contact replied')::int as replied_stop, " +
  "count(*) filter (where e.status = 'stopped' and coalesce(e.detail, '') <> 'Contact replied')::int as stopped_other, " +
  "count(*) filter (where e.status = 'failed')::int as failed " +
  "from drip_enrollments e left join drip_sequences q on q.id = e.sequence_id " +
  "where e.business_id = $1::text and e.created_at >= $2::timestamptz group by 1 order by 4 desc, 1 limit " + MAX_SEQUENCES;

export const STEPS_SQL =
  "select sequence_id, sequence_step, max(template_name) as template_name, " + COUNTS +
  " from template_sends where business_id = $1::uuid and sequence_id is not null and created_at >= $2::timestamptz " +
  "group by sequence_id, sequence_step order by sequence_id, sequence_step nulls last limit 400";

export const SEQ_NAMES_SQL =
  "select id::text as id, name, active from drip_sequences where business_id = $1::text and id::text = any($2::text[])";

export const SEQ_REASONS_SQL =
  "select e.sequence_id::text as id, e.status, left(coalesce(nullif(trim(e.detail), ''), ''), 300) as reason, count(*)::int as n " +
  "from drip_enrollments e where e.business_id = $1::text and e.created_at >= $2::timestamptz " +
  "and (e.status = 'failed' or (e.status = 'stopped' and coalesce(e.detail, '') <> 'Contact replied')) group by 1, 2, 3 order by 4 desc limit 300";

// Messages Meta accepted and later reported undelivered, for the listed batches and for sequence sends in the range.
export const DELIVERY_REASONS_SQL =
  "select batch_id, sequence_id, left(coalesce(error, ''), 300) as reason, count(*)::int as n from template_sends " +
  "where business_id = $1::uuid and wamid is not null and delivery_status = 'failed' and " +
  "(batch_id = any($2::text[]) or (sequence_id is not null and created_at >= $3::timestamptz)) group by 1, 2, 3 order by 4 desc limit 300";

export const OTHER_REASONS_SQL =
  "select case when wamid is null then 'not_sent' else 'delivery' end as stage, left(coalesce(error, ''), 300) as reason, count(*)::int as n " +
  "from template_sends where business_id = $1::uuid and batch_id is null and sequence_id is null and status = 'failed' " +
  "and created_at >= $2::timestamptz group by 1, 2 order by 3 desc limit 100";

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

// The counts of one group of messages, with the same rates as the Templates analytics page.
export function shapeSends(r) {
  const x = r || {};
  const sent = n(x.sent);
  const delivered = n(x.delivered);
  const read = n(x.read_n);
  const replied = n(x.replied);
  const failed = n(x.failed);
  const total = n(x.total);
  return {
    total,
    sent,
    delivered,
    read,
    replied,
    failed,
    delivered_rate: pct(delivered, sent),
    read_rate: pct(read, delivered),
    reply_rate: pct(replied, sent),
    failed_rate: pct(failed, total),
  };
}

// One reason as a short, safe label: no phone-like numbers, one line, at most 120 characters.
export function reasonKey(text) {
  let s = String(text || "").replace(/^Delivery failed:\s*/i, "").replace(/\s+/g, " ").trim();
  s = s.replace(/\+?\d[\d -]{6,}\d/g, "#");
  if (!s) return "No reason recorded";
  return s.length > 120 ? s.slice(0, 119) + "…" : s;
}

// Rows {reason, n} -> merged by reason label, largest first.
export function groupReasons(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const key = reasonKey(r.reason);
    by.set(key, (by.get(key) || 0) + n(r.n));
  }
  return [...by.entries()].map(([reason, count]) => ({ reason, n: count })).sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason));
}

const iso = (v) => (v ? new Date(v).toISOString() : null);

export function computeBatches(batches, sends, notSent, delivery) {
  const sendBy = new Map((sends || []).map((r) => [r.batch_id, r]));
  const group = (rows, pick) => {
    const m = new Map();
    for (const r of rows || []) {
      const id = r.batch_id;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(pick(r));
    }
    return m;
  };
  const notSentBy = group(notSent, (r) => ({ reason: r.reason, n: r.n }));
  const deliveryBy = group(delivery, (r) => ({ reason: r.reason, n: r.n }));
  return (batches || []).map((b) => {
    const row = sendBy.get(b.batch_id);
    const accepted = n(b.accepted);
    const notSentReasons = groupReasons(notSentBy.get(b.batch_id));
    const deliveryReasons = groupReasons(deliveryBy.get(b.batch_id));
    return {
      batch_id: b.batch_id,
      template: b.template_name || "",
      run_at: iso(b.run_at),
      contacts: n(b.contacts),
      waiting: n(b.waiting),
      accepted,
      failed: n(b.failed),
      skipped: n(b.skipped),
      cancelled: n(b.cancelled),
      tracked: !!row || accepted === 0,
      messages: shapeSends(row),
      not_sent_reasons: notSentReasons,
      delivery_reasons: deliveryReasons,
    };
  });
}

export function computeSequences(seqs, names, steps, notSent, delivery) {
  const out = new Map();
  const nameOf = new Map((names || []).map((r) => [r.id, r]));
  const open = (id) => {
    if (!out.has(id)) {
      const nm = nameOf.get(id);
      out.set(id, {
        id,
        name: (nm && nm.name) || "(deleted sequence)",
        active: nm ? nm.active !== false && nm.active !== "f" : false,
        enrolled: 0, going: 0, completed: 0, replied_stop: 0, stopped_other: 0, failed: 0,
        steps: [],
        messages: null,
        not_sent_reasons: [],
        stopped_reasons: [],
        delivery_reasons: [],
      });
    }
    return out.get(id);
  };
  for (const s of seqs || []) {
    const o = open(s.id);
    o.name = s.name || o.name;
    o.active = s.active === true || s.active === "t" || s.active === "true";
    o.enrolled = n(s.enrolled);
    o.going = n(s.going);
    o.completed = n(s.completed);
    o.replied_stop = n(s.replied_stop);
    o.stopped_other = n(s.stopped_other);
    o.failed = n(s.failed);
  }
  const sums = new Map();
  for (const r of steps || []) {
    const o = open(r.sequence_id);
    if (o.steps.length < MAX_STEPS) o.steps.push({ position: r.sequence_step === null || r.sequence_step === undefined ? null : n(r.sequence_step), template: r.template_name || "", ...shapeSends(r) });
    const acc = sums.get(r.sequence_id) || { total: 0, sent: 0, delivered: 0, read_n: 0, replied: 0, failed: 0 };
    for (const k of Object.keys(acc)) acc[k] += n(k === "read_n" ? r.read_n : r[k]);
    sums.set(r.sequence_id, acc);
  }
  for (const [id, acc] of sums) open(id).messages = shapeSends(acc);
  const bucket = (rows, filter, field) => {
    const m = new Map();
    for (const r of rows || []) {
      if (!filter(r)) continue;
      const id = r.id || r.sequence_id;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push({ reason: r.reason, n: r.n });
    }
    for (const [id, list] of m) if (out.has(id)) out.get(id)[field] = groupReasons(list);
  };
  bucket(notSent, (r) => r.status === "failed", "not_sent_reasons");
  bucket(notSent, (r) => r.status === "stopped", "stopped_reasons");
  bucket((delivery || []).filter((r) => r.sequence_id), () => true, "delivery_reasons");
  for (const o of out.values()) if (!o.messages) o.messages = shapeSends(null);
  return [...out.values()].sort((a, b) => b.enrolled - a.enrolled || b.messages.total - a.messages.total || a.name.localeCompare(b.name)).slice(0, MAX_SEQUENCES);
}

// All reasons in one list: how many came from batches, sequences and sends that belong to neither.
export function mergeReasons(batches, sequences, other) {
  const by = new Map();
  const add = (stage, where, list) => {
    for (const r of list || []) {
      const key = stage + "|" + r.reason;
      if (!by.has(key)) by.set(key, { reason: r.reason, stage, batch: 0, sequence: 0, other: 0, total: 0 });
      const row = by.get(key);
      row[where] += r.n;
      row.total += r.n;
    }
  };
  for (const b of batches || []) {
    add("not_sent", "batch", b.not_sent_reasons);
    add("delivery", "batch", b.delivery_reasons);
  }
  for (const s of sequences || []) {
    add("not_sent", "sequence", s.not_sent_reasons);
    add("stopped", "sequence", s.stopped_reasons);
    add("delivery", "sequence", s.delivery_reasons);
  }
  for (const stage of ["not_sent", "delivery"]) {
    add(stage, "other", groupReasons((other || []).filter((r) => r.stage === stage)));
  }
  return [...by.values()].sort((a, b) => b.total - a.total || a.reason.localeCompare(b.reason)).slice(0, MAX_REASONS);
}

export async function buildCampaignReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, days } = rangeOf(range, nowMs);
  const from = new Date(fromMs).toISOString();
  const [origin, since, batches, seqs, steps, other] = await Promise.all([
    query(env, ORIGIN_SQL, [businessId, from]),
    query(env, SINCE_SQL, [businessId]),
    query(env, BATCHES_SQL, [businessId, from]),
    query(env, SEQUENCES_SQL, [businessId, from]),
    query(env, STEPS_SQL, [businessId, from]),
    query(env, OTHER_REASONS_SQL, [businessId, from]),
  ]);
  const batchIds = batches.map((b) => b.batch_id);
  const seqIds = [...new Set([...seqs.map((s) => s.id), ...steps.map((s) => s.sequence_id)])];
  const [batchSends, batchNotSent, delivery, seqNames, seqNotSent] = await Promise.all([
    batchIds.length ? query(env, BATCH_SENDS_SQL, [businessId, batchIds]) : [],
    batchIds.length ? query(env, BATCH_REASONS_SQL, [businessId, batchIds]) : [],
    query(env, DELIVERY_REASONS_SQL, [businessId, batchIds, from]),
    seqIds.length ? query(env, SEQ_NAMES_SQL, [businessId, seqIds]) : [],
    seqs.length ? query(env, SEQ_REASONS_SQL, [businessId, from]) : [],
  ]);
  const byOrigin = new Map(origin.map((r) => [r.origin, r]));
  const batchOut = computeBatches(batches, batchSends, batchNotSent, delivery.filter((r) => r.batch_id));
  const seqOut = computeSequences(seqs, seqNames, steps, seqNotSent, delivery);
  const all = shapeSends(
    origin.reduce(
      (s, r) => {
        for (const k of Object.keys(s)) s[k] += n(r[k]);
        return s;
      },
      { total: 0, sent: 0, delivered: 0, read_n: 0, replied: 0, failed: 0 }
    )
  );
  return {
    from: days[0],
    to: days[days.length - 1],
    tracking_since: (since[0] && since[0].since) || null,
    totals: all,
    origin: {
      batch: shapeSends(byOrigin.get("batch")),
      sequence: shapeSends(byOrigin.get("sequence")),
      other: shapeSends(byOrigin.get("other")),
    },
    batches: batchOut,
    sequences: seqOut,
    reasons: mergeReasons(batchOut, seqOut, other),
  };
}
