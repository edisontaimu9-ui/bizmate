import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { query } from "../lib/db.js";
import { listTeam } from "../lib/team.js";
import { personName } from "../lib/assignment.js";
import { listRules, createRule, hasRules, listRuns } from "../lib/automations.js";
import { listEndpoints } from "../lib/webhooks.js";

// I9a: owner and manager only.
async function member(request, env) {
  const { uid } = await requireAuth(request, env);
  return requireMember(env, uid, MANAGER_UP);
}
const business = async (request, env) => (await member(request, env)).businessId;
// I9d: webhook addresses are the owner's. Only a name leaves here, never the full address (it can hold a secret).
const hookName = (e) => e.description || new URL(e.url).hostname;
const needPlan = async (env, id) => {
  if (!(await hasRules(env, id))) throw new HttpError("Automation rules are on the Business plan", 409);
};
const UUID = /^[0-9a-f-]{36}$/i;

export async function getAutomations(request, env) {
  const { businessId: id, role } = await member(request, env);
  const hooks = (await listEndpoints(env, id).catch(() => [])).map((e) => ({ id: e.id, name: hookName(e) }));
  const people = (await listTeam(env, id)).members.map((m) => ({ uid: m.uid, name: personName(m.display_name, m.email) }));
  // K2: the flows a rule can start (name only).
  const flows = await query(env, "select id, name, enabled from flows where business_id = $1::uuid order by created_at", [id]).catch(() => []);
  return json({ allowed: await hasRules(env, id), rules: await listRules(env, id), runs: await listRuns(env, id), people, hooks, flows, can_call: role === "owner" });
}
export async function postAutomation(request, env) {
  const { businessId: id, role } = await member(request, env);
  await needPlan(env, id);
  const body = await request.json().catch(() => null);
  if (body?.action === "call_webhook" && role !== "owner") throw new HttpError("Only the owner can add a webhook rule", 403);
  return json(await createRule(env, id, body), 201);
}
export async function patchAutomation(request, env, params) {
  const id = await business(request, env);
  const body = await request.json().catch(() => null);
  if (typeof body?.enabled !== "boolean" || !UUID.test(params.id)) throw new HttpError("Bad request", 422);
  if (body.enabled) await needPlan(env, id);
  const [row] = await query(env, "update automation_rules set enabled = $3::boolean where business_id = $1::uuid and id = $2::uuid returning id", [id, params.id, body.enabled]);
  if (!row) throw new HttpError("Rule not found", 404);
  return json(row);
}
export async function deleteAutomation(request, env, params) {
  const id = await business(request, env);
  if (!UUID.test(params.id)) throw new HttpError("Rule not found", 404);
  await query(env, "delete from automation_rules where business_id = $1::uuid and id = $2::uuid", [id, params.id]);
  return json({ ok: true });
}
