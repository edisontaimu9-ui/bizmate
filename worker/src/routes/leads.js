import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json } from "../lib/http.js";
import { leadsCsv } from "../lib/leadExport.js";
import { recordActivity } from "../lib/activity.js";

// GET /api/leads: customers a scored flow has labelled, best first.
export async function listLeads(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  // E4: with where each lead came from. Until the E4 SQL has run those columns do not exist,
  // so the list falls back to the plain columns instead of failing.
  const build = (extra) =>
    "SELECT c.id, c.name, c.whatsapp_number, c.collected, c.lead_score, c.lead_status, c.lead_flow, c.lead_at, " +
    extra +
    "(SELECT id FROM conversations v WHERE v.customer_id = c.id ORDER BY v.created_at DESC LIMIT 1) AS conversation_id " +
    "FROM customers c WHERE c.business_id = $1 AND c.lead_status IS NOT NULL " +
    "ORDER BY (CASE c.lead_status WHEN 'hot' THEN 0 WHEN 'warm' THEN 1 ELSE 2 END), c.lead_score DESC, c.lead_at DESC LIMIT 200";
  let rows;
  try {
    rows = await query(env, build("c.first_channel, c.first_source, c.first_source_details, "), [businessId]);
  } catch {
    rows = await query(env, build(""), [businessId]);
  }
  return json(rows);
}

// GET /api/leads/export (J12): owner and manager only (requireBusiness), written to the activity log.
export async function exportLeads(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const out = await leadsCsv(env, businessId);
  await recordActivity(env, businessId, uid, "leads_exported", { detail: { count: out.count } });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" });
  return json({ ...out, filename: `bizmate-leads-${day}.csv` }, 200, { "Cache-Control": "no-store" });
}
