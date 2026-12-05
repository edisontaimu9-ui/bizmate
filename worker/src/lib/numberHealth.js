import { query } from "./db.js";
import { queryWithNumbers } from "./numberLookup.js";
import { getAccessToken } from "./credentials.js";
import { pushToBusiness } from "./webpush.js";

// D4: connection status and messaging health of a WhatsApp number.
// One check = one Meta call (quality, messaging limit tier, name status, number
// status, token still works) plus one local query (last customer message, last
// send, failed sends in the last day). The result is stored in number_health so
// the bell, the scheduler and the operator page can read it without calling Meta.
// Levels: green (fine), yellow (look at it), red (act now), unknown (never checked).

const GRAPH = "https://graph.facebook.com/v21.0";
const STALE_MINUTES = 30;

// Asked in this order. If Meta refuses a field with code 100 (unknown field for
// this number), the next shorter list is tried, so a missing field never hides
// the token check.
const FIELD_SETS = [
  "display_phone_number,verified_name,quality_rating,messaging_limit_tier,name_status,status",
  "display_phone_number,verified_name,quality_rating",
  "display_phone_number,verified_name",
];
const TOKEN_CODES = new Set([190, 102, 10, 200]);

const ISO = (col) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

function up(v) {
  return v == null ? null : String(v).trim().toUpperCase() || null;
}

// state: ok | token (Meta rejected the token or cannot see the number) | unreachable
// (network, rate limit or Meta outage: says nothing about the number).
export async function fetchFromMeta(token, phoneNumberId) {
  let lastErr = "Meta returned an error";
  for (const fields of FIELD_SETS) {
    let res;
    try {
      res = await fetch(`${GRAPH}/${phoneNumberId}?fields=${fields}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      return { state: "unreachable", error: "Could not reach Meta." };
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return { state: "ok", data };
    const e = (data && data.error) || {};
    const code = Number(e.code);
    lastErr = e.message || `Meta returned ${res.status}`;
    if (res.status === 401 || res.status === 403 || TOKEN_CODES.has(code)) return { state: "token", error: lastErr };
    if (code !== 100) return { state: "unreachable", error: lastErr };
  }
  return { state: "token", error: lastErr };
}

// "TIER_250" -> "250 a day", "TIER_UNLIMITED" -> "Unlimited". Unknown text is shown as is.
export function tierLabel(tier) {
  const t = up(tier);
  if (!t) return null;
  const m = t.match(/^TIER_(\d+K?|UNLIMITED)$/);
  if (!m) return String(tier);
  return m[1] === "UNLIMITED" ? "Unlimited" : `${m[1]} a day`;
}

// Turns what Meta said plus the local numbers into a level and plain reasons.
export function judge(check, stats) {
  const reasons = [];
  let level = "green";
  const bump = (to, why) => {
    reasons.push(why);
    if (to === "red" || (to === "yellow" && level === "green")) level = to;
  };

  if (check.state === "token") {
    bump("red", `Access token problem: ${check.error || "Meta did not accept it"}`);
  } else if (check.state === "ok") {
    const d = check.data || {};
    const quality = up(d.quality_rating);
    if (quality === "RED") bump("red", "Meta rates this number's quality Red. Customers are blocking or reporting it.");
    else if (quality === "YELLOW") bump("yellow", "Meta rates this number's quality Yellow.");

    const name = up(d.name_status);
    if (name === "DECLINED") bump("red", "Meta declined the display name.");
    else if (name === "PENDING_REVIEW") bump("yellow", "The display name is waiting for Meta review.");
    else if (name === "EXPIRED") bump("yellow", "The display name approval expired.");

    const num = up(d.status);
    if (num && num !== "CONNECTED") {
      const red = ["DISCONNECTED", "RESTRICTED", "BANNED", "DELETED"].includes(num);
      bump(red ? "red" : "yellow", `Meta reports the number status as ${num.toLowerCase().replace(/_/g, " ")}.`);
    }
  }

  const failed = Number(stats && stats.failed_1d) || 0;
  if (failed >= 5) bump("yellow", `${failed} template sends failed in the last day.`);
  return { level, reasons };
}

// One statement for any number of businesses. Today one business has one number
// (D1 will change that), so business stats are number stats.
export async function statsFor(env, businessIds) {
  const out = new Map();
  if (!businessIds.length) return out;
  const rows = await query(
    env,
    "WITH ids AS (SELECT unnest($1::uuid[]) AS id) SELECT ids.id AS business_id, " +
      ISO("(SELECT max(created_at) FROM messages WHERE business_id = ids.id AND sender = 'customer')") + " AS last_inbound_at, " +
      ISO("greatest((SELECT max(created_at) FROM messages WHERE business_id = ids.id AND sender IN ('assistant', 'owner')), " +
        "(SELECT max(created_at) FROM template_sends WHERE business_id = ids.id AND status = 'accepted'))") + " AS last_send_at, " +
      "(SELECT count(*) FROM template_sends WHERE business_id = ids.id AND created_at > now() - interval '1 day' " +
        "AND (status = 'failed' OR delivery_status = 'failed')) AS failed_1d, " +
      "(SELECT count(*) FROM template_sends WHERE business_id = ids.id AND created_at > now() - interval '1 day') AS sends_1d " +
      "FROM ids",
    [businessIds]
  );
  for (const r of rows) out.set(r.business_id, r);
  return out;
}

export function viewOf(row, stats) {
  const s = stats || {};
  return {
    phone_number_id: row.phone_number_id,
    level: row.level || "unknown",
    reasons: Array.isArray(row.reasons) ? row.reasons : [],
    quality_rating: row.quality_rating || null,
    messaging_limit_tier: row.messaging_limit_tier || null,
    messaging_limit: tierLabel(row.messaging_limit_tier),
    name_status: row.name_status || null,
    number_status: row.number_status || null,
    display_phone_number: row.display_phone_number || null,
    verified_name: row.verified_name || null,
    token_ok: row.token_ok === undefined ? null : row.token_ok,
    error: row.error || null,
    checked_at: row.checked_at || null,
    level_since: row.level_since || null,
    last_inbound_at: s.last_inbound_at || null,
    last_send_at: s.last_send_at || null,
    failed_1d: Number(s.failed_1d) || 0,
    sends_1d: Number(s.sends_1d) || 0,
  };
}

async function loadStored(env, phoneNumberId) {
  try {
    const rows = await query(
      env,
      "SELECT *, " + ISO("checked_at") + " AS checked_iso, " + ISO("level_since") + " AS since_iso " +
        "FROM number_health WHERE phone_number_id = $1",
      [phoneNumberId]
    );
    if (!rows[0]) return null;
    return { ...rows[0], checked_at: rows[0].checked_iso, level_since: rows[0].since_iso };
  } catch (err) {
    console.error("number_health read failed (is the table created?)", msg(err));
    return null;
  }
}

async function store(env, businessId, row) {
  try {
    await query(
      env,
      "INSERT INTO number_health (phone_number_id, business_id, level, reasons, quality_rating, messaging_limit_tier, " +
        "name_status, number_status, display_phone_number, verified_name, token_ok, error, checked_at, level_since, alerted_level) " +
        "VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11::boolean, $12, now(), now(), $13) " +
        "ON CONFLICT (phone_number_id) DO UPDATE SET business_id = excluded.business_id, level = excluded.level, " +
        "reasons = excluded.reasons, quality_rating = excluded.quality_rating, messaging_limit_tier = excluded.messaging_limit_tier, " +
        "name_status = excluded.name_status, number_status = excluded.number_status, " +
        "display_phone_number = excluded.display_phone_number, verified_name = excluded.verified_name, " +
        "token_ok = excluded.token_ok, error = excluded.error, checked_at = now(), " +
        "level_since = CASE WHEN number_health.level IS DISTINCT FROM excluded.level OR number_health.business_id IS DISTINCT FROM excluded.business_id " +
        "THEN now() ELSE number_health.level_since END, alerted_level = excluded.alerted_level",
      [
        row.phone_number_id, businessId, row.level, JSON.stringify(row.reasons || []), row.quality_rating, row.messaging_limit_tier,
        row.name_status, row.number_status, row.display_phone_number, row.verified_name,
        row.token_ok === null || row.token_ok === undefined ? null : String(row.token_ok), row.error, row.alerted_level || null,
      ]
    );
  } catch (err) {
    console.error("number_health write failed (is the table created?)", msg(err));
  }
}

// Check one number now, store the result, push once when it turns red.
// Returns the view. Never throws for Meta or push problems.
export async function checkNumber(env, businessId, phoneNumberId) {
  const stored = await loadStored(env, phoneNumberId);

  let token = null;
  try {
    token = await getAccessToken(env, phoneNumberId);
  } catch (err) {
    console.error("number health: no token", msg(err));
  }
  const check = token
    ? await fetchFromMeta(token, phoneNumberId)
    : { state: "token", error: "No working access token is saved for this number." };

  let statsMap = new Map();
  try {
    statsMap = await statsFor(env, [businessId]);
  } catch (err) {
    console.error("number health: stats failed", msg(err));
  }
  const stats = statsMap.get(businessId) || null;

  // Meta unreachable says nothing about the number: keep the last known level.
  if (check.state === "unreachable") {
    if (stored) {
      await store(env, businessId, { ...stored, error: check.error, alerted_level: stored.alerted_level });
      return viewOf({ ...stored, error: check.error }, stats);
    }
    const row = { phone_number_id: phoneNumberId, level: "unknown", reasons: [], error: check.error, token_ok: null };
    await store(env, businessId, row);
    return viewOf({ ...row, checked_at: new Date().toISOString() }, stats);
  }

  const { level, reasons } = judge(check, stats);
  const d = (check.state === "ok" && check.data) || {};
  const row = {
    phone_number_id: phoneNumberId,
    level,
    reasons,
    quality_rating: up(d.quality_rating),
    messaging_limit_tier: up(d.messaging_limit_tier),
    name_status: up(d.name_status),
    number_status: up(d.status),
    display_phone_number: d.display_phone_number || (stored && stored.display_phone_number) || null,
    verified_name: d.verified_name || (stored && stored.verified_name) || null,
    token_ok: check.state === "ok",
    error: check.state === "token" ? check.error : null,
    alerted_level: level,
  };

  if (level === "red" && !(stored && stored.alerted_level === "red" && stored.business_id === businessId)) {
    const who = row.display_phone_number || "Your WhatsApp number";
    await pushToBusiness(env, businessId, {
      body: `${who} needs attention: ${reasons[0] || "problem found"} Open the WhatsApp page.`,
      tag: "number-health",
      url: "/pages/whatsapp.html",
    });
  }

  await store(env, businessId, row);
  return viewOf({ ...row, checked_at: new Date().toISOString(), level_since: stored && stored.level === level ? stored.level_since : new Date().toISOString() }, stats);
}

// Scheduler tick: check the connected number whose last check is oldest, if it is
// older than STALE_MINUTES. One number per tick keeps the tick inside the Workers
// Free subrequest limit (about 8 calls). Never throws.
export async function runHealthSweep(env) {
  try {
    const rows = await queryWithNumbers(
      env,
      (src) =>
        `SELECT a.business_id, a.phone_number_id FROM ${src} a ` +
        "LEFT JOIN number_health h ON h.phone_number_id = a.phone_number_id " +
        "WHERE a.status = 'connected' AND a.phone_number_id IS NOT NULL " +
        `AND (h.checked_at IS NULL OR h.checked_at < now() - interval '${STALE_MINUTES} minutes') ` +
        "ORDER BY h.checked_at NULLS FIRST LIMIT 1"
    );
    if (!rows[0]) return;
    await checkNumber(env, rows[0].business_id, rows[0].phone_number_id);
  } catch (err) {
    console.error("number health sweep failed", msg(err));
  }
}

// Used by the bell: red numbers of this business that are still its connected number.
export async function redNumbersFor(env, businessId) {
  return queryWithNumbers(
    env,
    (src) =>
      "SELECT h.display_phone_number, h.reasons, " + ISO("h.level_since") + " AS at " +
      `FROM number_health h JOIN ${src} a ON a.phone_number_id = h.phone_number_id AND a.business_id = h.business_id ` +
      "WHERE h.business_id = $1 AND a.status = 'connected' AND h.level = 'red'",
    [businessId]
  );
}
