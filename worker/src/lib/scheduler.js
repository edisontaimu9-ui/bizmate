import { query, updateOne } from "./db.js";
import { noteFailure, pushFailures } from "./webpush.js";
import { loadVerifiedTemplates } from "../routes/templates.js";
import { sendToCustomer, parseVariables, storedHeaderMedia } from "../routes/templateSend.js";

// Per tick. Same reason as the manual send limit: Workers cap subrequests.
const BATCH = 5;

// Claim due rows atomically so two overlapping ticks never take the same row.
const CLAIM_SQL =
  "UPDATE scheduled_sends SET status = 'sending', processed_at = now(), attempts = attempts + 1 WHERE id IN (" +
  "SELECT id FROM scheduled_sends WHERE status = 'scheduled' AND run_at <= now() " +
  "ORDER BY run_at, id LIMIT " + BATCH + " FOR UPDATE SKIP LOCKED) RETURNING *";

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

async function processRow(env, row, cache) {
  try {
    let info = cache.get(row.business_id);
    if (!info) {
      try {
        info = { ok: await loadVerifiedTemplates(env, row.business_id) };
      } catch (err) {
        info = { error: msg(err) };
      }
      cache.set(row.business_id, info);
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
      { businessId: row.business_id, templateName: row.template_name, language: row.language, tpl, specs, accessToken, phoneNumberId, headerMedia },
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

export async function runScheduledSends(env) {
  let rows;
  try {
    rows = await query(env, CLAIM_SQL, []);
  } catch (err) {
    console.error("scheduler claim failed", msg(err));
    return 0;
  }
  if (!rows.length) return 0;
  const cache = new Map();
  const failed = new Map();
  for (const row of rows) {
    const out = await processRow(env, row, cache);
    try {
      await updateOne(env, "scheduled_sends", { id: row.id }, { status: out.status, detail: String(out.detail || "").slice(0, 300) });
    } catch (err) {
      console.error("scheduled_sends update failed", msg(err));
    }
    if (out.status === "failed") noteFailure(failed, row.business_id, row.template_name);
  }
  await pushFailures(env, failed, "sched", "Scheduled", "/pages/templates.html"); // never throws
  return rows.length;
}
