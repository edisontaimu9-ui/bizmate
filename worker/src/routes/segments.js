import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { parseRules, cleanPurchase } from "../lib/segmentMatch.js";

const MAX_SEGMENTS = 30;
const MAX_NAME_LEN = 60;
const MAX_TAGS = 5;
const MAX_TAG_LEN = 40;
const MAX_FIELDS = 3;
const MAX_FIELD_KEY_LEN = 40;
const MAX_FIELD_VALUE_LEN = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Same normalisation as contact tags: lowercase, single spaces.
function cleanTags(input) {
  const raw = Array.isArray(input) ? input : String(input ?? "").split(",");
  const out = [];
  for (const t of raw) {
    const tag = String(t).trim().toLowerCase().replace(/\s+/g, " ").slice(0, MAX_TAG_LEN);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

function cleanFields(input) {
  const out = [];
  for (const f of Array.isArray(input) ? input : []) {
    const key = String((f && f.key) ?? "").trim().slice(0, MAX_FIELD_KEY_LEN);
    const value = String((f && f.value) ?? "").trim().slice(0, MAX_FIELD_VALUE_LEN);
    if (key && value) out.push({ key, value });
  }
  return out;
}

// GET /api/segments
export async function listSegments(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const rows = await query(
    env,
    "SELECT id, name, rules FROM segments WHERE business_id = $1 ORDER BY created_at DESC LIMIT 50",
    [businessId]
  );
  return json({ segments: rows.map((r) => ({ id: r.id, name: r.name, rules: parseRules(r.rules) })) });
}

// POST /api/segments { name, tags?, fields?: [{ key, value }], purchase?: { bought?, spent_over?, last_before? } }
// A segment is a saved filter: a contact matches when it has ALL the tags and
// every custom field equals its value (case-insensitive). Only the rules are
// stored here; the pages apply them to the contact list, and sends still
// re-check consent on the server.
export async function createSegment(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LEN);
  if (!name) throw new HttpError("Give the segment a name", 422);
  const tags = cleanTags(body.tags);
  const fields = cleanFields(body.fields);
  if (tags.length > MAX_TAGS) throw new HttpError(`At most ${MAX_TAGS} tags`, 422);
  if (fields.length > MAX_FIELDS) throw new HttpError(`At most ${MAX_FIELDS} custom fields`, 422);
  // F6: purchase rules (bought or never bought, spent over, last order before). Wrong values are refused, not dropped.
  const purchase = cleanPurchase(body.purchase);
  if (body.purchase && typeof body.purchase === "object" && Object.values(body.purchase).some((v) => v !== "" && v != null) && !purchase) {
    throw new HttpError("The purchase rule is not valid. Use bought or never bought, a number for spent over, and a date for last order before.", 422);
  }
  if (tags.length === 0 && fields.length === 0 && !purchase) throw new HttpError("Add at least one tag, custom field or purchase rule", 422);

  const count = await query(env, "SELECT count(*) AS n FROM segments WHERE business_id = $1", [businessId]);
  if (Number(count[0] && count[0].n) >= MAX_SEGMENTS) {
    throw new HttpError(`You can save at most ${MAX_SEGMENTS} segments. Delete one first.`, 409);
  }
  const dup = await query(
    env,
    "SELECT id FROM segments WHERE business_id = $1 AND lower(name) = lower($2::text) LIMIT 1",
    [businessId, name]
  );
  if (dup.length) throw new HttpError("A segment with this name already exists", 409);

  const rows = await query(
    env,
    "INSERT INTO segments (business_id, name, rules) VALUES ($1::text, $2::text, $3::jsonb) RETURNING id",
    [businessId, name, JSON.stringify(purchase ? { tags, fields, purchase } : { tags, fields })]
  );
  return json({ id: rows[0].id, name, rules: purchase ? { tags, fields, purchase } : { tags, fields } });
}

// POST /api/segments/delete { segmentId }
export async function deleteSegment(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));
  const segmentId = String(body.segmentId || "");
  if (!UUID_RE.test(segmentId)) throw new HttpError("Invalid segment id", 422);
  const gone = await query(
    env,
    "DELETE FROM segments WHERE id = $1::uuid AND business_id = $2 RETURNING id",
    [segmentId, businessId]
  );
  if (!gone.length) throw new HttpError("Segment not found", 404);
  return json({ deleted: true });
}
