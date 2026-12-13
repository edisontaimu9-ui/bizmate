import { query } from "./db.js";
import { HttpError } from "./http.js";

// E5: merge two customer profiles into one, and undo it.
//
// Rules, all deliberate:
//  - The profile WITH a WhatsApp number survives (so nothing about numbers, campaigns or
//    sequences has to move). With no number on either side, the older profile survives.
//    Two profiles that both have a WhatsApp number are never merged: a profile holds one number.
//  - Everything moves in ONE SQL statement (data-modifying CTEs), so it happens completely or not
//    at all. The undo log row is written by the same statement and says exactly which ids moved.
//  - The merged-away profile stays as an empty shell with merged_into set. Nothing is deleted.
//  - Consent only gets safer: an opt-out on either profile wins; an opt-in is never carried over.
//  - Undo restores both profiles. A field that was edited after the merge is left as it is.

// The customer columns the merge combines (only those that exist on the row are touched).
const FIELDS = [
  "name", "tags", "custom_fields", "collected",
  "lead_score", "lead_status", "lead_flow", "lead_at",
  "opt_in_status", "opt_in_at", "opted_out_at", "opt_in_source",
  "first_channel", "first_source", "first_source_details", "first_seen_at", "last_message_at",
];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const ts = (v) => (v ? new Date(v).getTime() : null);

export function chooseSurvivor(a, b) {
  if (a.whatsapp_number && b.whatsapp_number) {
    throw new HttpError("Both profiles have a WhatsApp number. A profile can hold only one, so they cannot be merged.", 409);
  }
  if (a.whatsapp_number) return { keep: a, drop: b };
  if (b.whatsapp_number) return { keep: b, drop: a };
  return ts(b.first_seen_at) < ts(a.first_seen_at) ? { keep: b, drop: a } : { keep: a, drop: b };
}

// The values the surviving profile gets. Pure, so it can be tested alone.
export function combineFields(keep, drop) {
  const out = {};
  const set = (k, v) => { if (has(keep, k)) out[k] = v; };
  set("name", keep.name || drop.name || null);
  set("tags", [...new Set([...(keep.tags || []), ...(drop.tags || [])])]);
  set("custom_fields", { ...(drop.custom_fields || {}), ...(keep.custom_fields || {}) });
  set("collected", { ...(drop.collected || {}), ...(keep.collected || {}) });

  // The stronger lead wins (higher score), the surviving profile on a tie.
  const takeDropLead = drop.lead_status && (!keep.lead_status || (drop.lead_score ?? -1) > (keep.lead_score ?? -1));
  const lead = takeDropLead ? drop : keep;
  for (const k of ["lead_score", "lead_status", "lead_flow", "lead_at"]) set(k, lead[k] ?? null);

  // Consent: only the safe direction moves.
  if (keep.opt_in_status !== "opted_out" && drop.opt_in_status === "opted_out") {
    set("opt_in_status", "opted_out");
    set("opted_out_at", drop.opted_out_at ?? null);
  }

  // Where the person first came from: whichever profile was seen first (when it knows).
  const dropFirst = ts(drop.first_seen_at) < ts(keep.first_seen_at);
  const [early, late] = dropFirst ? [drop, keep] : [keep, drop];
  const src = early.first_channel ? early : late.first_channel ? late : keep;
  for (const k of ["first_channel", "first_source", "first_source_details"]) set(k, src[k] ?? null);
  set("first_seen_at", dropFirst ? drop.first_seen_at : keep.first_seen_at);
  const lm = Math.max(ts(keep.last_message_at) ?? 0, ts(drop.last_message_at) ?? 0);
  set("last_message_at", lm ? new Date(lm).toISOString() : null);
  return out;
}

async function loadPair(env, businessId, idA, idB) {
  if (!idA || !idB || idA === idB) throw new HttpError("Pick two different profiles", 422);
  const rows = await query(env, "select * from customers where business_id = $1 and id = any($2::uuid[])", [businessId, `{${idA},${idB}}`]);
  const a = rows.find((r) => r.id === idA);
  const b = rows.find((r) => r.id === idB);
  if (!a || !b) throw new HttpError("Profile not found", 404);
  if (!has(a, "merged_into")) throw new HttpError("The E5 database update has not been run yet", 409);
  if (a.merged_into || b.merged_into) throw new HttpError("One of these profiles was already merged into another", 409);
  return [a, b];
}

function sets(fields, alias) {
  return fields.map((k) => `${k} = ${alias}.${k}`).join(", ");
}

const dbErr = (err) => {
  const m = err instanceof Error ? err.message : String(err);
  if (/conversations_one_open_per_customer/.test(m)) {
    return new HttpError("The E5 database update (the open chat index) has not been run yet", 409);
  }
  if (/merged_into|customer_merges/.test(m)) return new HttpError("The E5 database update has not been run yet", 409);
  return null;
};

// Merge profile B into profile A or the other way round (see chooseSurvivor). Returns
// { id (the log id), kept_id, merged_id, moved: { conversations, identities, ... } }.
export async function mergeCustomers(env, businessId, idA, idB, { actor, method = "manual" }) {
  const [a, b] = await loadPair(env, businessId, idA, idB);
  const { keep, drop } = chooseSurvivor(a, b);
  const after = combineFields(keep, drop);
  const keys = Object.keys(after);
  const before = {};
  for (const k of keys) before[k] = keep[k] ?? null;

  // The WhatsApp identity row of a profile that has a number (older rows may not have one yet).
  for (const c of [keep, drop]) {
    if (!c.whatsapp_number) continue;
    await query(
      env,
      "insert into customer_identities (business_id, customer_id, channel, external_id) values ($1, $2, 'whatsapp', $3) on conflict do nothing",
      [businessId, c.id, c.whatsapp_number]
    );
  }

  const live =
    "exists (select 1 from customers s where s.id = $2 and s.business_id = $3 and s.merged_into is null) and " +
    "exists (select 1 from customers k where k.id = $1 and k.business_id = $3 and k.merged_into is null)";
  const move = (name, table) =>
    `mv_${name} as (update ${table} set customer_id = $1 where customer_id = $2 and business_id = $3 and ${live} returning id)`;
  const agg = (name) => `(select coalesce(jsonb_agg(id), '[]'::jsonb) from mv_${name})`;
  const text =
    "with " +
    [
      move("conversations", "conversations"),
      move("identities", "customer_identities"),
      move("appointments", "appointments"),
      move("template_sends", "template_sends"),
      // I10: ids in other systems move too. The survivor's own id for a system wins, the other one stays on the merged profile.
      "mv_external_ids as (update customer_external_ids x set customer_id = $1 where x.customer_id = $2 and x.business_id = $3 and " + live +
        " and not exists (select 1 from customer_external_ids y where y.customer_id = $1 and y.system = x.system) returning x.id)",
      "shell as (update customers set whatsapp_number = null, tags = '{}', custom_fields = '{}'::jsonb, collected = '{}'::jsonb, " +
        "lead_score = null, lead_status = null, lead_flow = null, lead_at = null, merged_into = $1 " +
        "where id = $2 and business_id = $3 and merged_into is null and exists (select 1 from customers k where k.id = $1 and k.business_id = $3 and k.merged_into is null) returning id)",
      `kept as (update customers k set ${sets(keys, "r")} from jsonb_populate_record(null::customers, $4::jsonb) r ` +
        "where k.id = $1 and k.business_id = $3 and k.merged_into is null and exists (select 1 from customers s where s.id = $2 and s.business_id = $3 and s.merged_into is null) returning k.id)",
    ].join(", ") +
    " insert into customer_merges (business_id, kept_id, merged_id, actor, method, snapshot) " +
    "select $3, $1, $2, $5, $6, $7::jsonb || jsonb_build_object('moved', jsonb_build_object(" +
    `'conversations', ${agg("conversations")}, 'identities', ${agg("identities")}, 'appointments', ${agg("appointments")}, 'template_sends', ${agg("template_sends")}, 'external_ids', ${agg("external_ids")})) ` +
    "where exists (select 1 from shell) and exists (select 1 from kept) returning id, snapshot";

  const snapshot = { kept_before: before, kept_after: after, merged_before: drop };
  let rows;
  try {
    rows = await query(env, text, [keep.id, drop.id, businessId, JSON.stringify(after), String(actor), method, JSON.stringify(snapshot)]);
  } catch (err) {
    throw dbErr(err) || err;
  }
  if (!rows[0]) throw new HttpError("These profiles changed while merging. Reload and try again.", 409);
  return { id: rows[0].id, kept_id: keep.id, merged_id: drop.id, moved: rows[0].snapshot.moved };
}

// Put the two profiles back as they were. Only the newest merge of a profile can be undone.
export async function undoMerge(env, businessId, mergeId, { actor }) {
  const logs = await query(env, "select * from customer_merges where id = $1 and business_id = $2", [mergeId, businessId]);
  const log = logs[0];
  if (!log) throw new HttpError("Merge not found", 404);
  if (log.undone_at) throw new HttpError("This merge was already undone", 409);

  const newer = await query(
    env,
    "select id from customer_merges where business_id = $1 and undone_at is null and id <> $2 and created_at > $3 and (kept_id = $4 or merged_id = $4 or kept_id = $5 or merged_id = $5) limit 1",
    [businessId, log.id, log.created_at, log.kept_id, log.merged_id]
  );
  if (newer[0]) throw new HttpError("A newer merge involves one of these profiles. Undo that one first.", 409);

  const rows = await query(env, "select * from customers where business_id = $1 and id = any($2::uuid[])", [businessId, `{${log.kept_id},${log.merged_id}}`]);
  const kept = rows.find((r) => r.id === log.kept_id);
  const shell = rows.find((r) => r.id === log.merged_id);
  if (!kept || !shell || shell.merged_into !== kept.id) throw new HttpError("The profiles are no longer in the merged state", 409);

  const snap = log.snapshot;
  const moved = snap.moved || {};
  // Survivor: put back only the fields still equal to what the merge produced.
  const restore = {};
  for (const k of Object.keys(snap.kept_before || {})) {
    if (same(kept[k], snap.kept_after[k]) && !same(kept[k], snap.kept_before[k])) restore[k] = snap.kept_before[k];
  }
  const restoreKeys = Object.keys(restore);

  const ids = (a) => `{${(a || []).join(",")}}`;
  const ok = "exists (select 1 from customer_merges m where m.id = $9 and m.undone_at is null) and exists (select 1 from customers z where z.id = $2 and z.business_id = $3 and z.merged_into = $1)";
  const back = (name, table) =>
    `bk_${name} as (update ${table} set customer_id = $2 where business_id = $3 and customer_id = $1 and id = any($${{ conversations: 4, identities: 5, appointments: 10, template_sends: 11, external_ids: 12 }[name]}::uuid[]) and ${ok} returning id)`;
  const shellKeys = FIELDS.filter((k) => has(shell, k)).concat(["whatsapp_number", "merged_into"]);
  const parts = [
    // Chats: the ones that moved, plus any chat started since on an address that moves back.
    "bk_conversations as (update conversations set customer_id = $2 where business_id = $3 and customer_id = $1 and (id = any($4::uuid[]) or " +
      "(channel <> 'whatsapp' and exists (select 1 from customer_identities i where i.id = any($5::uuid[]) and i.channel = conversations.channel and i.external_id = conversations.external_id))) and " +
      ok + " returning id)",
    back("identities", "customer_identities"),
    back("appointments", "appointments"),
    back("template_sends", "template_sends"),
    back("external_ids", "customer_external_ids"),
    `shell as (update customers k set ${sets(shellKeys, "r")} from jsonb_populate_record(null::customers, $6::jsonb) r where k.id = $2 and k.business_id = $3 and k.merged_into = $1 and ${ok} returning k.id)`,
  ];
  if (restoreKeys.length) {
    parts.push(`kept as (update customers k set ${sets(restoreKeys, "r")} from jsonb_populate_record(null::customers, $7::jsonb) r where k.id = $1 and k.business_id = $3 and ${ok} returning k.id)`);
  }
  parts.push("mark as (update customer_merges set undone_at = now(), undone_by = $8 where id = $9 and business_id = $3 and undone_at is null and exists (select 1 from shell) returning id)");
  const text = `with ${parts.join(", ")} select (select count(*)::int from mark) as marked, ($7::text is null) as _p7`; // $7 is typed here so Postgres accepts it when nothing needs restoring

  let out;
  try {
    out = await query(env, text, [
      log.kept_id, log.merged_id, businessId, ids(moved.conversations), ids(moved.identities),
      JSON.stringify(snap.merged_before), JSON.stringify(restore), String(actor), log.id, ids(moved.appointments), ids(moved.template_sends), ids(moved.external_ids),
    ]);
  } catch (err) {
    throw dbErr(err) || err;
  }
  if (!out[0] || out[0].marked !== 1) throw new HttpError("The profiles changed while undoing. Reload and try again.", 409);
  return { kept_id: log.kept_id, merged_id: log.merged_id };
}
