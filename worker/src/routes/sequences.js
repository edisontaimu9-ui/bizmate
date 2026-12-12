import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { loadVerifiedTemplates } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";
import { parseVariables, parseHeaderMedia } from "./templateSend.js";

const MAX_STEPS = 10;
const MAX_CONTACTS = 1000;
const MAX_DELAY_MIN = 60 * 24 * 60; // 60 days
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANG_RE = /^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,4})?$/;

async function validateSteps(env, businessId, rawSteps, numberId = "") {
  const { templates } = await loadVerifiedTemplates(env, businessId, numberId);
  return rawSteps.map((s, i) => {
    const n = i + 1;
    const templateName = String((s && s.templateName) || "");
    const language = String((s && s.language) || "");
    if (!NAME_RE.test(templateName) || !LANG_RE.test(language)) throw new HttpError(`Step ${n}: invalid template`, 422);
    const delay = Number(s.delayMinutes);
    if (!Number.isInteger(delay) || delay < 0 || delay > MAX_DELAY_MIN) {
      throw new HttpError(`Step ${n}: delay must be 0 to 60 days`, 422);
    }
    const tpl = templates.find((t) => t.name === templateName && t.language === language);
    if (!tpl) throw new HttpError(`Step ${n}: template not found`, 404);
    if (tpl.status !== "APPROVED") throw new HttpError(`Step ${n}: template is ${tpl.status}, not APPROVED`, 422);
    if (!tpl.manualSendable) throw new HttpError(`Step ${n}: template cannot be sent from BizMate yet`, 422);
    let variables;
    try {
      variables = parseVariables(s.variables ?? [], tpl.totalVars);
    } catch (err) {
      throw new HttpError(`Step ${n}: ${err instanceof Error ? err.message : "invalid variables"}`, 422);
    }
    let headerMedia = null;
    try {
      headerMedia = parseHeaderMedia(s.headerMedia, tpl);
    } catch (err) {
      throw new HttpError(`Step ${n}: ${err instanceof Error ? err.message : "invalid header file"}`, 422);
    }
    return { position: n, templateName, language, delayMinutes: delay, variables, headerMedia };
  });
}

async function insertSteps(env, businessId, sequenceId, steps) {
  await query(
    env,
    "INSERT INTO drip_steps (sequence_id, business_id, position, template_name, language, variables, delay_minutes, header_media) " +
      "SELECT $1::uuid, $2::text, (s->>'position')::int, s->>'templateName', s->>'language', s->'variables', (s->>'delayMinutes')::int, NULLIF(s->'headerMedia', 'null'::jsonb) " +
      "FROM jsonb_array_elements($3::jsonb) AS s",
    [sequenceId, businessId, JSON.stringify(steps)]
  );
}

// POST /api/sequences
// { name, stopOnReply, steps: [{ templateName, language, delayMinutes, variables }] }
export async function createSequence(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "campaigns");
  const body = await request.json().catch(() => ({}));

  const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) throw new HttpError("Give the sequence a name", 422);
  const rawSteps = Array.isArray(body.steps) ? body.steps : [];
  if (rawSteps.length === 0) throw new HttpError("Add at least one step", 422);
  if (rawSteps.length > MAX_STEPS) throw new HttpError(`At most ${MAX_STEPS} steps`, 422);

  const numberId = cleanNumberId(body.numberId); // D5: empty = default number
  const steps = await validateSteps(env, businessId, rawSteps, numberId);

  // number_id is only written for a non-default number, so the default path works without the column.
  const seq = numberId
    ? await query(
        env,
        "INSERT INTO drip_sequences (business_id, name, stop_on_reply, number_id) VALUES ($1::text, $2::text, $3::boolean, $4::uuid) RETURNING id",
        [businessId, name, body.stopOnReply === false ? "false" : "true", numberId]
      )
    : await query(
        env,
        "INSERT INTO drip_sequences (business_id, name, stop_on_reply) VALUES ($1::text, $2::text, $3::boolean) RETURNING id",
        [businessId, name, body.stopOnReply === false ? "false" : "true"]
      );
  const sequenceId = seq[0] && seq[0].id;
  if (!sequenceId) throw new Error("Could not create sequence");
  try {
    await insertSteps(env, businessId, sequenceId, steps);
  } catch (err) {
    await query(env, "DELETE FROM drip_sequences WHERE id = $1::uuid", [sequenceId]).catch(() => {});
    throw err;
  }
  return json({ id: sequenceId, steps: steps.length });
}

function parseStoredVariables(v) {
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v : [];
}

function parseStoredMedia(v) {
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object" || typeof v.url !== "string") return null;
  return { url: v.url, filename: typeof v.filename === "string" ? v.filename : "" };
}

// GET /api/sequences : last 20 sequences with steps and enrollment counts.
export async function listSequences(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const seqs = await query(
    env,
    "SELECT * FROM drip_sequences WHERE business_id = $1 AND active = true ORDER BY created_at DESC LIMIT 20",
    [businessId]
  );
  const steps = await query(
    env,
    "SELECT sequence_id, position, template_name, language, variables, delay_minutes, header_media FROM drip_steps WHERE business_id = $1 ORDER BY sequence_id, position",
    [businessId]
  );
  const counts = await query(
    env,
    "SELECT sequence_id, status, count(*) AS n FROM drip_enrollments WHERE business_id = $1 GROUP BY sequence_id, status",
    [businessId]
  );
  return json({
    sequences: seqs.map((q) => {
      const c = {};
      for (const r of counts) if (r.sequence_id === q.id) c[r.status] = Number(r.n);
      return {
        id: q.id,
        name: q.name,
        numberId: q.number_id || null,
        stopOnReply: q.stop_on_reply === true || q.stop_on_reply === "t" || q.stop_on_reply === "true",
        steps: steps
          .filter((s) => s.sequence_id === q.id)
          .map((s) => ({
            position: Number(s.position),
            templateName: s.template_name,
            language: s.language,
            variables: parseStoredVariables(s.variables),
            delayMinutes: Number(s.delay_minutes),
            headerMedia: parseStoredMedia(s.header_media),
          })),
        counts: c,
      };
    }),
  });
}

// POST /api/sequences/enroll { sequenceId, contactIds }
export async function enrollContacts(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "campaigns");
  const body = await request.json().catch(() => ({}));
  const sequenceId = String(body.sequenceId || "");
  if (!UUID_RE.test(sequenceId)) throw new HttpError("Invalid sequence id", 422);
  const ids = Array.isArray(body.contactIds) ? [...new Set(body.contactIds.map(String))] : [];
  if (ids.length === 0) throw new HttpError("Choose at least one contact", 422);
  if (ids.length > MAX_CONTACTS) throw new HttpError(`At most ${MAX_CONTACTS} contacts per enrollment`, 422);
  if (!ids.every((id) => UUID_RE.test(id))) throw new HttpError("Invalid contact id", 422);

  const first = await query(
    env,
    "SELECT s.delay_minutes FROM drip_sequences q JOIN drip_steps s ON s.sequence_id = q.id AND s.position = 1 " +
      "WHERE q.id = $1::uuid AND q.business_id = $2 AND q.active = true",
    [sequenceId, businessId]
  );
  if (!first.length) throw new HttpError("Sequence not found", 404);
  const delay = Number(first[0].delay_minutes) || 0;

  const ok = await query(
    env,
    "SELECT id::text AS id FROM customers WHERE business_id::text = $1 AND opt_in_status = 'opted_in' AND whatsapp_number IS NOT NULL AND id::text = ANY($2::text[])",
    [businessId, ids]
  );
  const okIds = ok.map((r) => r.id);
  if (okIds.length === 0) throw new HttpError("None of the chosen contacts are opted in", 422);

  const added = await query(
    env,
    "INSERT INTO drip_enrollments (business_id, sequence_id, customer_id, next_run_at) " +
      "SELECT $1::text, $2::uuid, c, now() + ($3::int * interval '1 minute') FROM unnest($4::text[]) AS c " +
      "ON CONFLICT (sequence_id, customer_id) DO NOTHING RETURNING id",
    [businessId, sequenceId, String(delay), okIds]
  );
  return json({
    enrolled: added.length,
    notOptedIn: ids.length - okIds.length,
    alreadyEnrolled: okIds.length - added.length,
  });
}

// POST /api/sequences/stop { sequenceId } : stops every contact still waiting.
export async function stopSequence(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  const sequenceId = String(body.sequenceId || "");
  if (!UUID_RE.test(sequenceId)) throw new HttpError("Invalid sequence id", 422);
  const rows = await query(
    env,
    "UPDATE drip_enrollments SET status = 'stopped', detail = 'Stopped by you', processed_at = now() " +
      "WHERE business_id = $1 AND sequence_id = $2::uuid AND status = 'active' RETURNING id",
    [businessId, sequenceId]
  );
  return json({ stopped: rows.length });
}

// POST /api/sequences/update { sequenceId, name, stopOnReply, steps }
// Replaces name, stop-on-reply and all steps. Refused while any contact is
// still waiting (active or sending), so running enrollments never point at
// steps that changed underneath them.
export async function updateSequence(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "campaigns");
  const body = await request.json().catch(() => ({}));
  const sequenceId = String(body.sequenceId || "");
  if (!UUID_RE.test(sequenceId)) throw new HttpError("Invalid sequence id", 422);
  const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) throw new HttpError("Give the sequence a name", 422);
  const rawSteps = Array.isArray(body.steps) ? body.steps : [];
  if (rawSteps.length === 0) throw new HttpError("Add at least one step", 422);
  if (rawSteps.length > MAX_STEPS) throw new HttpError(`At most ${MAX_STEPS} steps`, 422);

  const found = await query(
    env,
    "SELECT id FROM drip_sequences WHERE id = $1::uuid AND business_id = $2 AND active = true",
    [sequenceId, businessId]
  );
  if (!found.length) throw new HttpError("Sequence not found", 404);
  const busy = await query(
    env,
    "SELECT count(*) AS n FROM drip_enrollments WHERE sequence_id = $1::uuid AND business_id = $2 AND status IN ('active', 'sending')",
    [sequenceId, businessId]
  );
  if (Number(busy[0] && busy[0].n) > 0) {
    throw new HttpError("Contacts are still waiting in this sequence. Stop them first, then edit.", 409);
  }

  // Validate everything before changing anything. D5: a body without numberId keeps the sequence's
  // number; a body with numberId "" moves it to the default; a number id moves it to that number.
  const changeNumber = body.numberId !== undefined;
  const numberId = changeNumber ? cleanNumberId(body.numberId) : null;
  let useNumber = numberId;
  if (!changeNumber) {
    const cur = await query(env, "SELECT * FROM drip_sequences WHERE id = $1::uuid AND business_id = $2", [sequenceId, businessId]);
    useNumber = (cur[0] && cur[0].number_id) || "";
  }
  const steps = await validateSteps(env, businessId, rawSteps, useNumber);

  await query(
    env,
    "UPDATE drip_sequences SET name = $1::text, stop_on_reply = $2::boolean WHERE id = $3::uuid AND business_id = $4",
    [name, body.stopOnReply === false ? "false" : "true", sequenceId, businessId]
  );
  if (changeNumber) {
    await query(env, "UPDATE drip_sequences SET number_id = $1::uuid WHERE id = $2::uuid AND business_id = $3", [numberId || null, sequenceId, businessId]);
  }
  await query(env, "DELETE FROM drip_steps WHERE sequence_id = $1::uuid AND business_id = $2", [sequenceId, businessId]);
  await insertSteps(env, businessId, sequenceId, steps);
  return json({ id: sequenceId, steps: steps.length });
}

// POST /api/sequences/delete { sequenceId }
// Soft delete: the sequence disappears from the list and can no longer be
// used, waiting contacts are stopped, and history rows are kept.
export async function deleteSequence(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  const sequenceId = String(body.sequenceId || "");
  if (!UUID_RE.test(sequenceId)) throw new HttpError("Invalid sequence id", 422);
  const gone = await query(
    env,
    "UPDATE drip_sequences SET active = false WHERE id = $1::uuid AND business_id = $2 AND active = true RETURNING id",
    [sequenceId, businessId]
  );
  if (!gone.length) throw new HttpError("Sequence not found", 404);
  const stopped = await query(
    env,
    "UPDATE drip_enrollments SET status = 'stopped', detail = 'Sequence deleted', processed_at = now() " +
      "WHERE business_id = $1 AND sequence_id = $2::uuid AND status = 'active' RETURNING id",
    [businessId, sequenceId]
  );
  return json({ deleted: true, stopped: stopped.length });
}
