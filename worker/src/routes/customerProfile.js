import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { profileOf, timelineOf, searchProfiles, profileLabel } from "../lib/customerProfile.js";
import { mergeCustomers, undoMerge } from "../lib/customerMerge.js";
import { recordActivity } from "../lib/activity.js";
import { query } from "../lib/db.js";
import { loadCommerce } from "../lib/orderStore.js";
import { purchaseSummary } from "../lib/purchases.js";

// E5: the profile panel API. Owner and manager only: it shows every channel a person used.

async function actor(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, MANAGER_UP);
  return { uid, businessId, role };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v) => {
  if (!UUID.test(String(v || ""))) throw new HttpError("Invalid id", 422);
  return String(v).toLowerCase();
};

// GET /api/customers/:id/profile
export async function getCustomerProfile(request, env, params) {
  const a = await actor(request, env);
  return json(await profileOf(env, a.businessId, uuid(params.id)));
}

// GET /api/customers/:id/timeline
export async function getTimeline(request, env, params) {
  const a = await actor(request, env);
  const limit = new URL(request.url).searchParams.get("limit");
  return json(await timelineOf(env, a.businessId, uuid(params.id), limit));
}

// GET /api/customers/:id/search?q=
export async function searchForMerge(request, env, params) {
  const a = await actor(request, env);
  const q = new URL(request.url).searchParams.get("q");
  return json(await searchProfiles(env, a.businessId, uuid(params.id), q));
}

// GET /api/customers/:id/purchases  (F6)
// What this person bought, all their merged profiles together. With orders turned off nothing shows.
export async function getPurchases(request, env, params) {
  const a = await actor(request, env);
  const id = uuid(params.id);
  const s = await loadCommerce(env, a.businessId).catch(() => null);
  if (!s || !s.enabled) return json({ enabled: false });
  return json(await purchaseSummary(env, a.businessId, id));
}

async function labelOf(env, businessId, id) {
  const r = await query(env, "select name, whatsapp_number, first_channel from customers where id = $1 and business_id = $2", [id, businessId]);
  return r[0] ? profileLabel(r[0]) : "a profile";
}

// POST /api/customers/:id/merge   { other_id, confirm: true }
// The two become one profile. confirm must be true, which the page sets only after the person agrees.
export async function mergeProfiles(request, env, params) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  if (body.confirm !== true) throw new HttpError("Please confirm the merge", 422);
  const id = uuid(params.id);
  const other = uuid(body.other_id);
  const labels = [await labelOf(env, a.businessId, id), await labelOf(env, a.businessId, other)];
  const out = await mergeCustomers(env, a.businessId, id, other, { actor: a.uid, method: "manual" });
  await recordActivity(env, a.businessId, a.uid, "customers_merged", { detail: { merge_id: out.id, a: labels[0], b: labels[1] } });
  return json({ ok: true, merge_id: out.id, kept_id: out.kept_id });
}

// POST /api/customer-merges/:id/undo   { confirm: true }
export async function undoProfileMerge(request, env, params) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  if (body.confirm !== true) throw new HttpError("Please confirm", 422);
  const out = await undoMerge(env, a.businessId, uuid(params.id), { actor: a.uid });
  await recordActivity(env, a.businessId, a.uid, "customers_unmerged", { detail: { merge_id: params.id } });
  return json({ ok: true, kept_id: out.kept_id, merged_id: out.merged_id });
}
