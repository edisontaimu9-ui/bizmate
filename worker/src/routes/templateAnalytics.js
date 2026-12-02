import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";

const RANGES = [7, 30, 90];
const TZ = "Africa/Blantyre";

// sent      = Meta accepted the message (has a message id)
// delivered = delivered or read (read implies delivered if that webhook was missed)
// read      = read receipt received (contacts with receipts off never count)
// replied   = contact messaged within 3 days of the send (time-window match)
// failed    = send or delivery failed
const COUNTS = `
  count(*) as total,
  count(*) filter (where wamid is not null) as sent,
  count(*) filter (where delivered_at is not null or read_at is not null) as delivered,
  count(*) filter (where read_at is not null) as read_n,
  count(*) filter (where replied_at is not null) as replied,
  count(*) filter (where status = 'failed') as failed`;

const WHERE = `business_id = $1 and created_at >= now() - ($2::int * interval '1 day')`;

function pct(n, d) {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

function shape(r) {
  const total = Number(r.total) || 0;
  const sent = Number(r.sent) || 0;
  const delivered = Number(r.delivered) || 0;
  const read = Number(r.read_n) || 0;
  const replied = Number(r.replied) || 0;
  const failed = Number(r.failed) || 0;
  return {
    total,
    sent,
    delivered,
    read,
    replied,
    failed,
    deliveredRate: pct(delivered, sent),
    readRate: pct(read, delivered),
    replyRate: pct(replied, sent),
    failedRate: pct(failed, total),
  };
}

// GET /api/templates/analytics?days=7|30|90  (read-only)
// Totals, per-template and per-day counts and rates from template_sends.
// Days are bucketed in Malawi time. business_id comes from the auth user only.
export async function templateAnalytics(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const raw = new URL(request.url).searchParams.get("days");
  const days = raw === null || raw === "" ? 30 : Number(raw);
  if (!RANGES.includes(days)) throw new HttpError("days must be 7, 30 or 90", 422);

  const params = [businessId, days];
  const [totalRows, tplRows, dayRows] = await Promise.all([
    query(env, `select ${COUNTS} from template_sends where ${WHERE}`, params),
    query(
      env,
      `select template_name, ${COUNTS} from template_sends where ${WHERE}
       group by template_name order by count(*) desc, template_name limit 100`,
      params
    ),
    query(
      env,
      `select to_char(created_at at time zone '${TZ}', 'YYYY-MM-DD') as day, ${COUNTS}
       from template_sends where ${WHERE}
       group by day order by day desc limit 100`,
      params
    ),
  ]);

  return json({
    days,
    timezone: TZ,
    totals: shape(totalRows[0] || {}),
    byTemplate: tplRows.map((r) => ({ templateName: r.template_name, ...shape(r) })),
    byDay: dayRows.map((r) => ({ day: r.day, ...shape(r) })),
  });
}
