import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectMany } from "../lib/db.js";
import { json } from "../lib/http.js";

// GET /api/templates/sends  (read-only): the 50 most recent template sends.
export async function listTemplateSends(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const rows = await selectMany(env, "template_sends", { business_id: businessId }, { order: "created_at.desc", limit: 50 });
  const customers = await selectMany(env, "customers", { business_id: businessId }, { limit: 5000 });
  const byId = new Map(customers.map((c) => [c.id, c]));

  const sends = rows.map((r) => {
    const c = byId.get(r.customer_id);
    return {
      id: r.id,
      templateName: r.template_name,
      customerName: (c && c.name) || null,
      number: (c && c.whatsapp_number) || null,
      status: r.status,
      deliveryStatus: r.delivery_status || null,
      sentAt: r.sent_at || null,
      deliveredAt: r.delivered_at || null,
      readAt: r.read_at || null,
      repliedAt: r.replied_at || null,
      billable: typeof r.billable === "boolean" ? r.billable : null,
      pricingCategory: r.pricing_category || null,
      error: r.error || null,
      createdAt: r.created_at,
    };
  });
  return json({ sends });
}
