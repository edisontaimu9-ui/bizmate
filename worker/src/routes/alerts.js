import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, ANY_ROLE } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json } from "../lib/http.js";
import { redNumbersFor } from "../lib/numberHealth.js";
import { billingAlerts } from "../lib/billing.js";

const AT = "to_char(max(%COL%) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS at";
const MAX_ALERTS = 15;

function clip(s, n = 200) {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
}

async function safe(label, promise) {
  try {
    return await promise;
  } catch (err) {
    console.error("alerts query failed", label, err instanceof Error ? err.message : String(err));
    return [];
  }
}

// Problems from the last 7 days, grouped so one bad batch is one row.
// Everything is derived from tables that already exist, nothing new is stored.
// - template_sends: Meta refused the send, or later reported the delivery failed
// - scheduled_sends and drip_enrollments: failures that never reached Meta
//   (template gone, file missing, templates could not load). Meta errors are
//   left out there because template_sends already shows them.
export async function buildAlerts(env, businessId) {
  const [sends, scheduled, drips, numbers] = await Promise.all([
    safe("sends", query(
      env,
      "SELECT template_name, coalesce(nullif(error, ''), 'Send failed') AS detail, count(*) AS n, " +
        AT.replace("%COL%", "created_at") + " " +
        "FROM template_sends WHERE business_id = $1 AND created_at > now() - interval '7 days' " +
        "AND (status = 'failed' OR delivery_status = 'failed') " +
        "GROUP BY template_name, 2 ORDER BY max(created_at) DESC LIMIT 10",
      [businessId]
    )),
    safe("scheduled", query(
      env,
      "SELECT template_name, coalesce(detail, '') AS detail, count(*) AS n, " +
        AT.replace("%COL%", "processed_at") + " " +
        "FROM scheduled_sends WHERE business_id = $1 AND status = 'failed' " +
        "AND processed_at > now() - interval '7 days' AND coalesce(detail, '') NOT LIKE 'Meta %' " +
        "GROUP BY template_name, 2 ORDER BY max(processed_at) DESC LIMIT 10",
      [businessId]
    )),
    safe("sequences", query(
      env,
      "SELECT coalesce(q.name, 'deleted sequence') AS name, coalesce(e.detail, '') AS detail, count(*) AS n, " +
        AT.replace("%COL%", "e.processed_at") + " " +
        "FROM drip_enrollments e LEFT JOIN drip_sequences q ON q.id = e.sequence_id " +
        "WHERE e.business_id = $1 AND e.status = 'failed' " +
        "AND e.processed_at > now() - interval '7 days' AND coalesce(e.detail, '') NOT LIKE 'Meta %' " +
        "GROUP BY q.name, 2 ORDER BY max(e.processed_at) DESC LIMIT 10",
      [businessId]
    )),
    safe("number", redNumbersFor(env, businessId)),
  ]);

  const out = [];
  for (const r of sends) {
    out.push({
      kind: "send",
      title: `Template "${clip(r.template_name, 80)}" failed for ${Number(r.n)} message(s)`,
      detail: clip(r.detail),
      at: r.at,
      href: "templates.html",
    });
  }
  for (const r of scheduled) {
    out.push({
      kind: "scheduled",
      title: `Scheduled "${clip(r.template_name, 80)}" failed for ${Number(r.n)} contact(s)`,
      detail: clip(r.detail) || "Failed",
      at: r.at,
      href: "templates.html",
    });
  }
  for (const r of drips) {
    out.push({
      kind: "sequence",
      title: `Sequence "${clip(r.name, 80)}" failed for ${Number(r.n)} contact(s)`,
      detail: clip(r.detail) || "Failed",
      at: r.at,
      href: "sequences.html",
    });
  }
  // D4: a red WhatsApp number stays in the list while it is red (at = when it turned red)
  for (const r of numbers) {
    const why = Array.isArray(r.reasons) && r.reasons.length ? r.reasons.join(" ") : "Open the WhatsApp page.";
    out.push({
      kind: "number",
      title: r.display_phone_number ? `WhatsApp number ${clip(r.display_phone_number, 40)} needs attention` : "WhatsApp number needs attention",
      detail: clip(why),
      at: r.at,
      href: "whatsapp.html",
    });
  }
  out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  return out.slice(0, MAX_ALERTS);
}

// GET /api/alerts  (read-only)
export async function listAlerts(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, ANY_ROLE);
  if (role === "agent") return json({ alerts: [] });
  const alerts = await buildAlerts(env, businessId);
  // G3: failed plan payments are for the owner only (billing is owner only).
  if (role === "owner") alerts.push(...(await safe("billing", billingAlerts(env, businessId))));
  return json({ alerts });
}
