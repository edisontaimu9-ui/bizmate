import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json } from "../lib/http.js";

// GET /api/leads: customers a scored flow has labelled, best first.
export async function listLeads(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const rows = await query(
    env,
    "SELECT c.id, c.name, c.whatsapp_number, c.collected, c.lead_score, c.lead_status, c.lead_flow, c.lead_at, " +
      "(SELECT id FROM conversations v WHERE v.customer_id = c.id ORDER BY v.created_at DESC LIMIT 1) AS conversation_id " +
      "FROM customers c WHERE c.business_id = $1 AND c.lead_status IS NOT NULL " +
      "ORDER BY (CASE c.lead_status WHEN 'hot' THEN 0 WHEN 'warm' THEN 1 ELSE 2 END), c.lead_score DESC, c.lead_at DESC LIMIT 200",
    [businessId]
  );
  return json(rows);
}
