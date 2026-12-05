import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { HttpError, json } from "../lib/http.js";
import { verifyWaba } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const NAME_RE = /^[a-z0-9_]{1,512}$/;
const ID_RE = /^\d{5,32}$/;

// Pure: returns {name, id|null}. Throws HttpError 422.
export function parseDeleteInput(input) {
  const i = input && typeof input === "object" ? input : {};
  const name = String(i.name ?? "").trim();
  if (!NAME_RE.test(name)) throw new HttpError("Template name looks wrong", 422);
  const rawId = i.id == null ? "" : String(i.id).trim();
  if (rawId && !ID_RE.test(rawId)) throw new HttpError("Template id looks wrong", 422);
  return { name, id: rawId || null };
}

// With an id only that one language is deleted. Without it Meta deletes the
// name in every language.
export async function metaDeleteTemplate(token, wabaId, { name, id }) {
  const url = new URL(`${GRAPH}/${wabaId}/message_templates`);
  url.searchParams.set("name", name);
  if (id) url.searchParams.set("hsm_id", id);
  const res = await fetch(url.toString(), { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const e = (data && data.error) || {};
    const msg = e.error_user_msg || e.message || `request failed (${res.status})`;
    console.error(`Meta Graph DELETE message_templates failed: ${res.status} ${e.message || ""}`);
    throw new HttpError(`Meta says: ${msg}`, 502);
  }
  return data;
}

// POST /api/templates/delete   { name, id? }
export async function deleteTemplate(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const rawInput = await request.json().catch(() => ({}));
  const input = parseDeleteInput(rawInput);
  const { accessToken, wabaId } = await verifyWaba(env, businessId, cleanNumberId(rawInput && rawInput.numberId));

  // Refuse while something still waiting would try to send it (matched by name).
  const rows = await query(
    env,
    "SELECT " +
      "(SELECT count(*) FROM scheduled_sends WHERE business_id = $1 AND template_name = $2 AND status IN ('scheduled', 'sending')) AS sched, " +
      "(SELECT count(DISTINCT s.sequence_id) FROM drip_steps s JOIN drip_enrollments e ON e.sequence_id = s.sequence_id " +
      "WHERE s.business_id = $1 AND s.template_name = $2 AND e.status IN ('active', 'sending')) AS seqs",
    [businessId, input.name]
  );
  const sched = Number((rows[0] && rows[0].sched) || 0);
  const seqs = Number((rows[0] && rows[0].seqs) || 0);
  if (sched > 0) throw new HttpError(`${sched} scheduled send(s) still use this template. Cancel them first.`, 409);
  if (seqs > 0) throw new HttpError(`${seqs} sequence(s) with people still in them use this template. Stop or edit them first.`, 409);

  await metaDeleteTemplate(accessToken, wabaId, input);
  return json({ deleted: true, name: input.name });
}
