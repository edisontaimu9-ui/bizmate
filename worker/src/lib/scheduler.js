import { hasFeature } from "./planFeatures.js";
import { query, updateOne } from "./db.js";
import { noteFailure, pushFailures } from "./webpush.js";
import { loadVerifiedTemplates } from "../routes/templates.js";
import { sendToCustomer, parseVariables, storedHeaderMedia } from "../routes/templateSend.js";

// Messages claimed at a time. Same reason as the manual send limit: Workers cap
// subrequests (Free plan: 50 per request, and one send uses about 6 of them).
// A tick works through up to tickBudget(env) messages in chunks of this size.
export const CHUNK = 5;
const DEFAULT_BUDGET = 5;
const MAX_BUDGET = 100;

// Messages per tick (scheduled sends and drip steps together), from the TICK_BUDGET
// var in wrangler.toml. Default 5 is the safe value on the Workers Free plan.
export function tickBudget(env) {
  const n = Math.floor(Number(env && env.TICK_BUDGET));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_BUDGET;
  return Math.min(n, MAX_BUDGET);
}

// Claim due rows atomically so two overlapping ticks never take the same row.
// Fairness: the candidates are ranked per business (rn = 1 is a business's oldest
// due row), and the batch takes rn = 1 of every business before anyone's rn = 2,
// so one business with a long queue cannot starve the others. FOR UPDATE cannot be
// combined with a window function at the same query level, hence the nesting.
const CLAIM_SQL = (n) =>
  "UPDATE scheduled_sends SET status = 'sending', processed_at = now(), attempts = attempts + 1 WHERE id IN (" +
  "SELECT id FROM scheduled_sends WHERE status = 'scheduled' AND id IN (" +
  "SELECT id FROM (SELECT id, run_at, row_number() OVER (PARTITION BY business_id ORDER BY run_at, id) AS rn " +
  "FROM scheduled_sends WHERE status = 'scheduled' AND run_at <= now()) q " +
  "ORDER BY rn, run_at, id LIMIT " + n + ") FOR UPDATE SKIP LOCKED) RETURNING *";

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

async function processRow(env, row, cache) {
  try {
    if (!(await campaignsAllowed(env, row.business_id, cache))) return { status: "skipped", detail: "Your plan does not include campaigns" }; // G4b-4
    // D5: one template load per business AND number (empty number = the default).
    const key = row.business_id + ":" + (row.number_id || "");
    let info = cache.get(key);
    if (!info) {
      try {
        info = { ok: await loadVerifiedTemplates(env, row.business_id, row.number_id || "") };
      } catch (err) {
        info = { error: msg(err) };
      }
      cache.set(key, info);
    }
    if (info.error) return { status: "failed", detail: "Could not load templates: " + info.error };
    const { phoneNumberId, templates, accessToken } = info.ok;
    const tpl = templates.find((t) => t.name === row.template_name && t.language === row.language);
    if (!tpl) return { status: "failed", detail: "Template no longer found" };
    if (tpl.status !== "APPROVED" || !tpl.manualSendable) {
      return { status: "failed", detail: `Template is ${tpl.status} or not sendable now` };
    }
    const specs = parseVariables(row.variables, tpl.totalVars);
    let headerMedia = null;
    try {
      headerMedia = storedHeaderMedia(row.header_media, tpl);
    } catch (err) {
      return { status: "failed", detail: msg(err).slice(0, 300) };
    }
    const r = await sendToCustomer(
      env,
      { businessId: row.business_id, templateName: row.template_name, language: row.language, tpl, specs, accessToken, phoneNumberId, headerMedia, batchId: row.batch_id },
      row.customer_id
    );
    if (r.outcome === "accepted") return { status: "sent", detail: r.detail };
    if (r.outcome === "failed") return { status: "failed", detail: r.detail };
    return { status: "skipped", detail: r.detail };
  } catch (err) {
    console.error("scheduled send error", msg(err));
    return { status: "failed", detail: "Unexpected error" };
  }
}

// Works through due rows in chunks of CHUNK until the budget is used, nothing more is
// due, or the deadline passes (no new chunk starts after it). Each chunk is claimed
// round-robin per business, so fairness holds chunk by chunk. Returns how many
// rows were claimed. One failure push per business per tick (never throws).
export async function runScheduledSends(env, budget = DEFAULT_BUDGET, deadline = Infinity) {
  const cache = new Map();
  const failed = new Map();
  let used = 0;
  while (used < budget && Date.now() < deadline) {
    const want = Math.min(CHUNK, budget - used);
    let rows;
    try {
      rows = await query(env, CLAIM_SQL(want), []);
    } catch (err) {
      console.error("scheduler claim failed", msg(err));
      break;
    }
    if (!rows.length) break;
    for (const row of rows) {
      const out = await processRow(env, row, cache);
      try {
        await updateOne(env, "scheduled_sends", { id: row.id }, { status: out.status, detail: String(out.detail || "").slice(0, 300) });
      } catch (err) {
        console.error("scheduled_sends update failed", msg(err));
      }
      if (out.status === "failed") noteFailure(failed, row.business_id, row.template_name);
    }
    used += rows.length;
    if (rows.length < want) break; // nothing more is due
  }
  await pushFailures(env, failed, "sched", "Scheduled", "/pages/templates.html"); // never throws
  return used;
}

// G4b-4: one plan lookup per business per tick.
async function campaignsAllowed(env, businessId, cache) {
  const key = "plan:" + businessId;
  if (!cache.has(key)) cache.set(key, await hasFeature(env, businessId, "campaigns"));
  return cache.get(key);
}
