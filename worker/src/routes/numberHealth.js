import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { numberByPhoneId, defaultNumberForBusiness, queryWithNumbers } from "../lib/numberLookup.js";
import { checkNumber, statsFor, viewOf } from "../lib/numberHealth.js";
import { requireAdmin } from "./adminWhatsapp.js";
import { json, HttpError } from "../lib/http.js";

const ISO = (col) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

// GET /api/whatsapp/health  (owner)
// Checks the business's number with Meta now, stores the result and returns it.
export async function getNumberHealth(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const account = await defaultNumberForBusiness(env, businessId); // D1b
  if (!account || account.status !== "connected" || !account.phone_number_id) {
    return json({ connected: false });
  }
  const health = await checkNumber(env, businessId, account.phone_number_id);
  return json({ connected: true, mode: account.access_token_enc ? "own" : "shared", ...health });
}

// Every connected number of every business, from the stored checks (no Meta calls).
async function adminList(env) {
  let rows;
  try {
    rows = await queryWithNumbers(
      env,
      (src) =>
        "SELECT a.business_id, b.name AS business_name, a.phone_number_id, a.waba_id, (a.access_token_enc IS NOT NULL) AS own, " +
        "h.level, h.reasons, h.quality_rating, h.messaging_limit_tier, h.name_status, h.number_status, " +
        "h.display_phone_number, h.verified_name, h.token_ok, h.error, " +
        ISO("h.checked_at") + " AS checked_at, " + ISO("h.level_since") + " AS level_since " +
        `FROM ${src} a JOIN businesses b ON b.id = a.business_id ` +
        "LEFT JOIN number_health h ON h.phone_number_id = a.phone_number_id " +
        "WHERE a.status = 'connected' AND a.phone_number_id IS NOT NULL " +
        "ORDER BY CASE h.level WHEN 'red' THEN 0 WHEN 'yellow' THEN 1 WHEN 'green' THEN 3 ELSE 2 END, b.name LIMIT 200"
    );
  } catch (err) {
    console.error("admin health list failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Could not read number_health. Run the D4 SQL from MEMORY.md first.", 500);
  }
  const stats = await statsFor(env, [...new Set(rows.map((r) => r.business_id))]);
  return rows.map((r) => ({
    business_name: r.business_name,
    mode: r.own ? "own" : "shared",
    waba_id: r.waba_id,
    ...viewOf(r, stats.get(r.business_id)),
  }));
}

// GET /api/admin/whatsapp/health  (platform admin)
export async function getAdminHealth(request, env) {
  await requireAdmin(request, env);
  return json({ numbers: await adminList(env) });
}

// POST /api/admin/whatsapp/health/refresh  { phoneNumberId }  (platform admin)
// Checks one number with Meta now, then returns the whole list.
export async function refreshAdminHealth(request, env) {
  await requireAdmin(request, env);
  const body = await request.json().catch(() => ({}));
  const id = String(body.phoneNumberId ?? "").trim();
  if (!/^\d{5,32}$/.test(id)) throw new HttpError("Invalid phone number ID", 422);
  const account = await numberByPhoneId(env, id); // D1b
  if (!account || account.status !== "connected") throw new HttpError("That number is not connected to a business.", 404);
  await checkNumber(env, account.business_id, id);
  return json({ numbers: await adminList(env) });
}
