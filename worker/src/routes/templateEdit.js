import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { HttpError, json } from "../lib/http.js";
import { loadVerifiedTemplates } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";
import { buildTemplatePayload } from "./templateCreate.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const ID_RE = /^\d{5,32}$/;

// Variables a sender must fill: distinct {{n}} in the body, plus one if a link
// button ends in {{1}}. Same count as totalVars in shapeTemplate.
export function totalVarsOf(components) {
  let n = 0;
  for (const c of components || []) {
    if (c.type === "BODY") n += new Set(String(c.text || "").match(/\{\{\d+\}\}/g) || []).size;
    if (c.type === "BUTTONS") {
      for (const b of c.buttons || []) if (b.type === "URL" && String(b.url || "").endsWith("{{1}}")) n += 1;
    }
  }
  return n;
}

// Meta replaces ALL components with the ones sent.
export async function postEdit(token, templateId, components, category = null) {
  const res = await fetch(`${GRAPH}/${templateId}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(category ? { category, components } : { components }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const e = (data && data.error) || {};
    const msg = e.error_user_msg || e.message || `request failed (${res.status})`;
    console.error(`Meta Graph POST template edit failed: ${res.status} ${e.message || ""}`);
    throw new HttpError(`Meta says: ${msg}`, 502);
  }
  return data;
}

// A media header template needs a fresh sample handle on every edit (Meta keeps no
// reusable handle) and must keep its format, because scheduled sends and drip steps
// hold a file of that type. A text or no-header template cannot gain a media header here.
export function checkEditMedia(tpl, input) {
  const have = tpl && tpl.edit && tpl.edit.headerMedia ? tpl.edit.headerMedia.format : null;
  const m = input && input.headerMedia && typeof input.headerMedia === "object" ? input.headerMedia : null;
  const label = { IMAGE: "image", VIDEO: "video", DOCUMENT: "PDF" };
  if (!have) {
    if (m) throw new HttpError("This template has no media header. Changing the header type is not supported here.", 422);
    return;
  }
  if (!m || !String(m.handle ?? "").trim()) {
    throw new HttpError(`Pick a new sample ${label[have]} for the header first. Meta needs one to save an edit.`, 422);
  }
  if (String(m.format ?? "").toUpperCase() !== have) {
    throw new HttpError(`The header is a ${label[have]} header and must stay one. Pick a ${label[have]} sample.`, 422);
  }
}

// POST /api/templates/edit   { id, header, headerMedia, body, examples, footer, quickReplies, url, phone }
// Name, language and category come from the live template, never from the client.
export async function editTemplate(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const input = await request.json().catch(() => ({}));
  const id = String((input && input.id) ?? "").trim();
  if (!ID_RE.test(id)) throw new HttpError("Template id looks wrong", 422);

  const { templates, accessToken } = await loadVerifiedTemplates(env, businessId, cleanNumberId(input && input.numberId));
  const tpl = templates.find((t) => t.id === id);
  if (!tpl) throw new HttpError("Template not found in your WhatsApp Business Account", 404);
  if (!tpl.editable) throw new HttpError(tpl.editableReason || "This template cannot be edited here", 422);

  // The category of an APPROVED template cannot be changed (Meta rule). A Rejected
  // or Paused one can, which is the usual fix after a wrong-category rejection.
  const wantCategory = String(input.category || tpl.category).toUpperCase();
  if (wantCategory !== tpl.category && tpl.status === "APPROVED") {
    throw new HttpError("The category of an approved template cannot be changed", 422);
  }
  checkEditMedia(tpl, input);
  const payload = buildTemplatePayload({ ...input, name: tpl.name, category: wantCategory, language: tpl.language });

  // If the number of variables changes, anything still waiting that fills the
  // old number would break. Refuse while such work exists (matched by name).
  if (totalVarsOf(payload.components) !== tpl.totalVars) {
    const rows = await query(
      env,
      "SELECT " +
        "(SELECT count(*) FROM scheduled_sends WHERE business_id = $1 AND template_name = $2 AND status IN ('scheduled', 'sending')) AS sched, " +
        "(SELECT count(DISTINCT s.sequence_id) FROM drip_steps s JOIN drip_enrollments e ON e.sequence_id = s.sequence_id " +
        "WHERE s.business_id = $1 AND s.template_name = $2 AND e.status IN ('active', 'sending')) AS seqs",
      [businessId, tpl.name]
    );
    const sched = Number((rows[0] && rows[0].sched) || 0);
    const seqs = Number((rows[0] && rows[0].seqs) || 0);
    if (sched > 0) throw new HttpError(`This changes the number of variables and ${sched} scheduled send(s) still use it. Cancel them first.`, 409);
    if (seqs > 0) throw new HttpError(`This changes the number of variables and ${seqs} sequence(s) with people still in them use it. Stop or edit them first.`, 409);
  }

  await postEdit(accessToken, id, payload.components, payload.category !== tpl.category ? payload.category : null);
  return json({ edited: true, name: tpl.name });
}
