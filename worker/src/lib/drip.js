import { runWebhookDeliveries } from "./webhooks.js";
import { runHubspotQueue } from "./hubspot.js";
import { hasFeature } from "./planFeatures.js";
import { query, updateOne } from "./db.js";
import { noteFailure, pushFailures } from "./webpush.js";
import { recoverStuck } from "./recover.js";
import { runDueReminders } from "./reminders.js";
import { runRoutingSweep } from "./routing.js";
import { runHumanStepIn } from "./humanStepIn.js";
import { runAutoReturn } from "./autoReturn.js";
import { runHealthSweep } from "./numberHealth.js";
import { runScheduledSends, tickBudget, CHUNK } from "./scheduler.js";
import { runPaymentReminders } from "./payments.js";
import { runFollowUps } from "./followups.js";
import { runStockSweep } from "./stockSweep.js";
import { runCatalogAutoSync } from "./catalogSync.js";
import { sweepSubscriptionPayments } from "./billing.js";
import { sweepOrderPayments } from "./orderPay.js";
import { runBillingSweep } from "./billingLifecycle.js";
import { loadVerifiedTemplates } from "../routes/templates.js";
import { sendToCustomer, parseVariables, storedHeaderMedia } from "../routes/templateSend.js";

// Scheduled sends and drip steps share one budget per tick (Workers cap
// subrequests), so a busy schedule can delay drips a little.
const TICK_SECONDS = 20; // no new chunk starts after this long (the pinger gives up at about 30 s)
const RETRY_MS = 15 * 60 * 1000;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

export async function runDueWork(env) {
  try {
    await recoverStuck(env, { afterAccepted }); // settle rows stuck on 'sending', never throws
  } catch (err) {
    console.error("recover failed", msg(err));
  }
  try {
    await runDueReminders(env); // follow-up reminders for staff, never throws
  } catch (err) {
    console.error("reminders failed", msg(err));
  }
  try {
    await runWebhookDeliveries(env); // I3: a few outgoing webhooks per tick, never throws
  } catch (err) {
    console.error("webhook deliveries failed", msg(err));
  }
  try {
    await runHubspotQueue(env); // I10d: a few HubSpot syncs per tick, never throws
  } catch (err) {
    console.error("hubspot queue failed", msg(err));
  }
  const budget = tickBudget(env);
  const deadline = Date.now() + TICK_SECONDS * 1000;
  const used = Number(await runScheduledSends(env, budget, deadline)) || 0;
  const ctx = { cache: new Map(), failed: new Map() };
  let left = budget - used;
  try {
    while (left > 0 && Date.now() < deadline) {
      const n = Math.min(CHUNK, left);
      const got = await runDripSteps(env, n, ctx);
      left -= got;
      if (got < n) break; // nothing more is due
    }
  } catch (err) {
    console.error("drip run failed", msg(err));
  }
  await pushFailures(env, ctx.failed, "seq", "Sequence", "/pages/sequences.html"); // never throws
  // F7: payment reminders for unpaid orders (a few per tick, only when the send budget was not fully used).
  if (left > 0) {
    try {
      await runPaymentReminders(env);
    } catch (err) {
      console.error("payment reminders failed", msg(err));
    }
  }
  // F8: abandoned cart nudges and post-purchase follow-ups (a couple per tick, only when the send budget was not fully used).
  if (left > 0) {
    try {
      await runFollowUps(env);
    } catch (err) {
      console.error("follow-ups failed", msg(err));
    }
  }
  // F10: availability follows stock, low stock alerts, back in stock messages, then the automatic Meta catalogue update (one business).
  if (left > 0) {
    try {
      await runStockSweep(env);
      await runCatalogAutoSync(env);
    } catch (err) {
      console.error("stock sweep failed", msg(err));
    }
  }
  // H3: chats with a person where nobody replied for a few minutes (a couple per tick, only when the send budget was not fully used).
  if (left > 0) {
    await runHumanStepIn(env); // never throws
    await runAutoReturn(env); // H4: quiet chats go back to the assistant, never throws
  }
  // G4: plans whose period ended move to grace or Free (always, it is a few cheap statements); the owner reminders only with spare budget. Never throws.
  await runBillingSweep(env, { notices: left > 0 });
  // G3: plan payments still pending after 10 minutes (a lost or late webhook): at most 2 per tick, only when the send budget was not fully used.
  if (left > 0) {
    try {
      await sweepSubscriptionPayments(env, 2);
    } catch (err) {
      console.error("plan payment sweep failed", msg(err));
    }
  }
  if (left > 0) {
    try { await sweepOrderPayments(env); } catch (err) { console.error("order payment sweep failed", msg(err)); }
  }
  await runRoutingSweep(env); // chats waiting for an agent (C7), last so it can never delay a send, never throws
  // D4: number health, one number per tick, only when the send budget was not fully used
  // (keeps a full tick inside the Workers Free subrequest limit). Never throws.
  if (left > 0) await runHealthSweep(env);
}

async function runDripSteps(env, limit, ctx) {
  const n = Math.max(1, Math.min(CHUNK, Math.floor(limit)));
  let rows;
  try {
    // Claim atomically so overlapping ticks never take the same enrollment.
    // Round-robin per business (see CLAIM_SQL in scheduler.js): rn = 1 of every
    // business before anyone's rn = 2.
    rows = await query(
      env,
      "UPDATE drip_enrollments SET status = 'sending', processed_at = now(), attempts = attempts + 1 WHERE id IN (" +
        "SELECT id FROM drip_enrollments WHERE status = 'active' AND id IN (" +
        "SELECT id FROM (SELECT id, next_run_at, row_number() OVER (PARTITION BY business_id ORDER BY next_run_at, id) AS rn " +
        "FROM drip_enrollments WHERE status = 'active' AND next_run_at <= now()) q " +
        "ORDER BY rn, next_run_at, id LIMIT " + n + ") FOR UPDATE SKIP LOCKED) RETURNING *",
      []
    );
  } catch (err) {
    console.error("drip claim failed", msg(err));
    return 0;
  }
  if (!rows.length) return 0;

  const enrollmentIds = rows.map((r) => r.id);
  const seqIds = [...new Set(rows.map((r) => r.sequence_id))];
  const seqs = await query(env, "SELECT * FROM drip_sequences WHERE id = ANY($1::uuid[])", [seqIds]);
  const steps = await query(
    env,
    "SELECT sequence_id, position, template_name, language, variables, delay_minutes, header_media FROM drip_steps WHERE sequence_id = ANY($1::uuid[]) ORDER BY sequence_id, position",
    [seqIds]
  );
  const repliedRows = await query(
    env,
    "SELECT e.id FROM drip_enrollments e WHERE e.id = ANY($1::uuid[]) AND EXISTS (" +
      "SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id " +
      "WHERE c.customer_id::text = e.customer_id AND m.sender = 'customer' AND m.created_at > e.enrolled_at)",
    [enrollmentIds]
  );
  const replied = new Set(repliedRows.map((r) => r.id));
  const seqMap = new Map(seqs.map((q) => [q.id, q]));
  const { cache, failed } = ctx;

  for (const row of rows) {
    const out = await processEnrollment(env, row, seqMap, steps, replied, cache);
    try {
      await updateOne(env, "drip_enrollments", { id: row.id }, { ...out, attempts: 0 }); // finished normally: reset the retry count
    } catch (err) {
      console.error("drip_enrollments update failed", msg(err));
    }
    if (out.status === "failed") noteFailure(failed, row.business_id, (seqMap.get(row.sequence_id) || {}).name);
  }
  return rows.length;
}

// What the enrollment becomes once step `pos` went out. Shared with recover.js.
export function afterAccepted(mine, pos) {
  const next = mine.find((s) => Number(s.position) === pos + 1);
  if (!next) return { status: "completed", detail: `Step ${pos} sent (last step)` };
  return {
    status: "active",
    next_position: pos + 1,
    next_run_at: new Date(Date.now() + (Number(next.delay_minutes) || 0) * 60000).toISOString(),
    detail: `Step ${pos} sent`,
  };
}

function isTrue(v) {
  return v === true || v === "t" || v === "true";
}

async function processEnrollment(env, row, seqMap, steps, replied, cache) {
  const pos = Number(row.next_position);
  try {
    const seq = seqMap.get(row.sequence_id);
    if (!seq) return { status: "failed", detail: "Sequence no longer exists" };
    if (!isTrue(seq.active)) return { status: "stopped", detail: "Sequence was deleted" };
    if (isTrue(seq.stop_on_reply) && replied.has(row.id)) return { status: "stopped", detail: "Contact replied" };

    if (!(await campaignsAllowed(env, row.business_id, cache))) return { status: "stopped", detail: "Your plan does not include campaigns" }; // G4b-4

    const mine = steps.filter((s) => s.sequence_id === row.sequence_id);
    const step = mine.find((s) => Number(s.position) === pos);
    if (!step) return { status: "failed", detail: `Step ${pos} is missing` };

    // D5: the sequence's own number (empty = the default), one template load per business and number.
    const numberId = seq.number_id || "";
    const key = row.business_id + ":" + numberId;
    let info = cache.get(key);
    if (!info) {
      try {
        info = { ok: await loadVerifiedTemplates(env, row.business_id, numberId) };
      } catch (err) {
        info = { error: msg(err) };
      }
      cache.set(key, info);
    }
    if (info.error) return { status: "failed", detail: ("Could not load templates: " + info.error).slice(0, 300) };
    const { phoneNumberId, templates, accessToken } = info.ok;
    const tpl = templates.find((t) => t.name === step.template_name && t.language === step.language);
    if (!tpl) return { status: "failed", detail: "Template no longer found" };
    if (tpl.status !== "APPROVED" || !tpl.manualSendable) return { status: "failed", detail: `Template is ${tpl.status} or not sendable now` };

    const specs = parseVariables(step.variables, tpl.totalVars);
    let headerMedia = null;
    try {
      headerMedia = storedHeaderMedia(step.header_media, tpl);
    } catch (err) {
      return { status: "failed", detail: msg(err).slice(0, 300) };
    }
    const r = await sendToCustomer(
      env,
      { businessId: row.business_id, templateName: step.template_name, language: step.language, tpl, specs, accessToken, phoneNumberId, headerMedia, sequenceId: row.sequence_id, sequenceStep: pos },
      row.customer_id
    );

    if (r.outcome === "accepted") return afterAccepted(mine, pos);
    if (r.outcome === "failed") return { status: "failed", detail: String(r.detail || "").slice(0, 300) };
    if (r.reason === "duplicate") {
      return { status: "active", next_run_at: new Date(Date.now() + RETRY_MS).toISOString(), detail: "Waiting: same template sent very recently" };
    }
    return { status: "stopped", detail: String(r.detail || "").slice(0, 300) };
  } catch (err) {
    console.error("drip enrollment error", msg(err));
    return { status: "failed", detail: "Unexpected error" };
  }
}

// G4b-4: one plan lookup per business per tick.
async function campaignsAllowed(env, businessId, cache) {
  const key = "plan:" + businessId;
  if (!cache.has(key)) cache.set(key, await hasFeature(env, businessId, "campaigns"));
  return cache.get(key);
}
