import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { loadVerifiedTemplates } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";
import { parseVariables, parseHeaderMedia } from "./templateSend.js";
import { tickBudget } from "../lib/scheduler.js";

const MAX_CONTACTS = 1000;
const MIN_LEAD_MS = 2 * 60 * 1000;
const MAX_LEAD_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANG_RE = /^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,4})?$/;

// POST /api/templates/schedule
// { templateName, language, contactIds, variables, runAt (ISO) }
// Stores one row per opted-in contact. The cron job sends them later and
// re-checks consent, template status and duplicates at send time.
export async function scheduleTemplate(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "campaigns");
  const body = await request.json().catch(() => ({}));

  const templateName = String(body.templateName || "");
  const language = String(body.language || "");
  if (!NAME_RE.test(templateName)) throw new HttpError("Invalid template name", 422);
  if (!LANG_RE.test(language)) throw new HttpError("Invalid template language", 422);

  const ids = Array.isArray(body.contactIds) ? [...new Set(body.contactIds.map(String))] : [];
  if (ids.length === 0) throw new HttpError("Choose at least one contact", 422);
  if (ids.length > MAX_CONTACTS) throw new HttpError(`At most ${MAX_CONTACTS} contacts per schedule`, 422);
  if (!ids.every((id) => UUID_RE.test(id))) throw new HttpError("Invalid contact id", 422);

  const runAtMs = Date.parse(String(body.runAt || ""));
  if (!Number.isFinite(runAtMs)) throw new HttpError("Invalid date and time", 422);
  const lead = runAtMs - Date.now();
  if (lead < MIN_LEAD_MS) throw new HttpError("Pick a time at least 2 minutes from now", 422);
  if (lead > MAX_LEAD_MS) throw new HttpError("Pick a time within the next 30 days", 422);

  const numberId = cleanNumberId(body.numberId); // D5: empty = default number
  const { templates } = await loadVerifiedTemplates(env, businessId, numberId);
  const tpl = templates.find((t) => t.name === templateName && t.language === language);
  if (!tpl) throw new HttpError("Template not found in your WhatsApp Business Account", 404);
  if (tpl.status !== "APPROVED") throw new HttpError(`Template is ${tpl.status}, not APPROVED`, 422);
  if (!tpl.manualSendable) throw new HttpError(`This template cannot be sent from BizMate yet: it ${tpl.manualUnsupportedReason}`, 422);
  const specs = parseVariables(body.variables ?? [], tpl.totalVars);
  const headerMedia = parseHeaderMedia(body.headerMedia, tpl);

  const ok = await query(
    env,
    "SELECT id::text AS id FROM customers WHERE business_id::text = $1 AND opt_in_status = 'opted_in' AND whatsapp_number IS NOT NULL AND id::text = ANY($2::text[])",
    [businessId, ids]
  );
  const okIds = ok.map((r) => r.id);
  if (okIds.length === 0) throw new HttpError("None of the chosen contacts are opted in", 422);

  const batchId = crypto.randomUUID();
  const insertArgs = [businessId, batchId, templateName, language, JSON.stringify(specs), new Date(runAtMs).toISOString(), okIds, headerMedia ? JSON.stringify(headerMedia) : null];
  if (numberId) {
    // D5: remember the chosen number (scheduled_sends.number_id). Only written for a non-default
    // number, so the default path is the same SQL as before and works without the new column.
    await query(
      env,
      "INSERT INTO scheduled_sends (business_id, batch_id, customer_id, template_name, language, variables, run_at, header_media, number_id) " +
        "SELECT $1::text, $2::text, c, $3::text, $4::text, $5::jsonb, $6::timestamptz, $8::jsonb, $9::uuid FROM unnest($7::text[]) AS c",
      [...insertArgs, numberId]
    );
  } else {
    await query(
      env,
      "INSERT INTO scheduled_sends (business_id, batch_id, customer_id, template_name, language, variables, run_at, header_media) " +
        "SELECT $1::text, $2::text, c, $3::text, $4::text, $5::jsonb, $6::timestamptz, $8::jsonb FROM unnest($7::text[]) AS c",
      insertArgs
    );
  }
  // Sends go out at tickBudget per pinger call (one call a minute), so a big
  // list takes a while. Tell the owner roughly how long, and that they can close the app.
  const perMinute = tickBudget(env);
  return json({
    batchId,
    scheduled: okIds.length,
    skipped: ids.length - okIds.length,
    runAt: new Date(runAtMs).toISOString(),
    perMinute,
    estimatedMinutes: Math.ceil(okIds.length / perMinute),
  });
}

// GET /api/templates/scheduled : last 20 batches with per-status counts.
export async function listScheduled(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const rows = await query(
    env,
    "SELECT batch_id, template_name, language, " +
      "to_char(min(run_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS run_at, " +
      "count(*) AS total, " +
      "count(*) FILTER (WHERE status = 'scheduled') AS scheduled, " +
      "count(*) FILTER (WHERE status = 'sending') AS sending, " +
      "count(*) FILTER (WHERE status = 'sent') AS sent, " +
      "count(*) FILTER (WHERE status = 'failed') AS failed, " +
      "count(*) FILTER (WHERE status = 'skipped') AS skipped, " +
      "count(*) FILTER (WHERE status = 'cancelled') AS cancelled, " +
      "max(detail) FILTER (WHERE status IN ('failed', 'skipped')) AS note " +
      "FROM scheduled_sends WHERE business_id = $1 " +
      "GROUP BY batch_id, template_name, language ORDER BY min(run_at) DESC LIMIT 20",
    [businessId]
  );
  return json({
    batches: rows.map((r) => ({
      batchId: r.batch_id,
      templateName: r.template_name,
      language: r.language,
      runAt: r.run_at,
      total: Number(r.total),
      scheduled: Number(r.scheduled),
      sending: Number(r.sending),
      sent: Number(r.sent),
      failed: Number(r.failed),
      skipped: Number(r.skipped),
      cancelled: Number(r.cancelled),
      note: r.note || null,
    })),
  });
}

// POST /api/templates/scheduled/cancel { batchId }
// Cancels rows still waiting. Rows already picked up by the cron cannot be recalled.
export async function cancelScheduled(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  const batchId = String(body.batchId || "");
  if (!UUID_RE.test(batchId)) throw new HttpError("Invalid batch id", 422);
  const rows = await query(
    env,
    "UPDATE scheduled_sends SET status = 'cancelled', processed_at = now() " +
      "WHERE business_id = $1 AND batch_id = $2 AND status = 'scheduled' RETURNING id",
    [businessId, batchId]
  );
  return json({ cancelled: rows.length });
}
