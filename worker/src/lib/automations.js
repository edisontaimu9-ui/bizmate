import { query } from "./db.js";
import { HttpError } from "./http.js";
import { isMember } from "./assignment.js";
import { coverageMap, coversChat } from "./numberAccess.js";
import { pushToBusiness } from "./webpush.js";

// I9a: "when this event happens, change the customer". No messages are sent.
export const TRIGGERS = ["customer.created", "message.received", "handoff.requested", "lead.captured", "order.created", "order.status_changed", "order.paid"];
export const ACTIONS = ["add_tag", "remove_tag", "set_field", "assign"];
const MAX_RULES = 20;
const SQL = {
  add_tag: "update customers set tags = array_append(tags, $3::text) where business_id = $1::uuid and id = $2::uuid and not ($3::text = any(tags)) and cardinality(tags) < 30 returning id",
  remove_tag: "update customers set tags = array_remove(tags, $3::text) where business_id = $1::uuid and id = $2::uuid and $3::text = any(tags) returning id",
  set_field: "update customers set custom_fields = custom_fields || jsonb_build_object($3::text, $4::text) where business_id = $1::uuid and id = $2::uuid returning id",
};
const short = (v, max) => String(v ?? "").trim().slice(0, max);

export function cleanRule(b) {
  const r = { event: b?.event, action: b?.action, value: short(b?.value, b?.action === "assign" ? 128 : 40), field_key: short(b?.field_key, 40), match_text: short(b?.match_text, 100) };
  if (!TRIGGERS.includes(r.event)) throw new HttpError("Choose when the rule runs", 422);
  if (!ACTIONS.includes(r.action)) throw new HttpError("Choose what the rule does", 422);
  if (!r.value) throw new HttpError(r.action === "set_field" ? "Enter a value" : r.action === "assign" ? "Choose a person" : "Enter a tag", 422);
  if (r.action === "set_field" && !r.field_key) throw new HttpError("Enter a field name", 422);
  if (r.event !== "message.received") r.match_text = "";
  return r;
}

export async function hasRules(env, businessId) {
  const [p] = await query(env, "select 1 as x from subscriptions s join subscription_plans p on p.id = s.plan_id where s.business_id = $1::uuid and p.features->>'automation_rules' = 'true'", [businessId]);
  return !!p;
}

export async function listRules(env, businessId) {
  return query(env, "select id, event, action, value, field_key, match_text, enabled, runs, last_run_at from automation_rules where business_id = $1::uuid order by created_at", [businessId]);
}

export async function createRule(env, businessId, body) {
  const r = cleanRule(body);
  if (r.action === "assign" && !(await isMember(env, businessId, r.value))) throw new HttpError("That person is not on your team", 422);
  const [made] = await query(env,
    "insert into automation_rules (business_id, event, action, value, field_key, match_text) select $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text " +
    `where (select count(*) from automation_rules where business_id = $1::uuid) < ${MAX_RULES} returning id`,
    [businessId, r.event, r.action, r.value, r.field_key, r.match_text]);
  if (!made) throw new HttpError(`You can have up to ${MAX_RULES} rules`, 409);
  return made;
}

// Gives an unheld open chat to the rule's person. Never takes a chat from someone.
async function assignChat(env, businessId, uid, body, customerId) {
  if (!(await isMember(env, businessId, uid))) return "Skipped: person is no longer on the team";
  const [chat] = await query(env,
    "select id, channel, number_id from conversations where business_id = $1::uuid and customer_id = $2::uuid and status <> 'closed' and assigned_to is null " +
    "and ($3::uuid is null or id = $3::uuid) order by created_at desc limit 1",
    [businessId, customerId, body.conversation_id || null]);
  if (!chat) return "Skipped: no unassigned open chat";
  const pool = await coverageMap(env, businessId);
  const [m] = await query(env, "select role from business_members where business_id = $1::uuid and uid = $2::text", [businessId, uid]);
  const cov = pool.map.get(uid);
  if (m?.role === "agent" && cov && !coversChat({ ...cov, defaultId: pool.defaultId }, chat)) return "Skipped: that agent cannot open this chat";
  const done = await query(env,
    "update conversations set assigned_to = $3::text, assigned_at = now(), assigned_by = 'auto', awaiting_route = false " +
    "where business_id = $1::uuid and id = $2::uuid and assigned_to is null and status <> 'closed' returning id",
    [businessId, chat.id, uid]);
  if (!done.length) return "Skipped: someone else got the chat";
  await pushToBusiness(env, businessId, { toUid: uid, conversationId: chat.id, body: "A chat was assigned to you." });
  return "Done";
}

async function applyRule(env, businessId, r, body, customerId) {
  if (r.action === "assign") return assignChat(env, businessId, r.value, body, customerId);
  const params = r.action === "set_field" ? [businessId, customerId, r.field_key, r.value] : [businessId, customerId, r.value];
  return (await query(env, SQL[r.action], params)).length ? "Done" : "No change";
}

async function logRun(env, businessId, ruleId, customerId, result) {
  try {
    await query(env, "insert into automation_runs (business_id, rule_id, customer_id, result) values ($1::uuid, $2::uuid, $3::uuid, $4::text)", [businessId, ruleId, customerId, result]);
    await query(env, "delete from automation_runs where id in (select id from automation_runs where business_id = $1::uuid order by id desc offset 200)", [businessId]);
  } catch (err) {
    console.error("automation log failed", String(err?.message || err));
  }
}

export async function listRuns(env, businessId) {
  return query(env,
    "select a.result, a.created_at, r.action, r.value, c.name as customer from automation_runs a join automation_rules r on r.id = a.rule_id " +
    "left join customers c on c.id = a.customer_id where a.business_id = $1::uuid order by a.id desc limit 20", [businessId]).catch(() => []);
}

// Never throws. Rules change customers and chats directly and emit no events, so they cannot loop.
export async function runAutomations(env, businessId, type, data) {
  try {
    if (!businessId || !TRIGGERS.includes(type)) return;
    const rules = await query(env, "select * from automation_rules where business_id = $1::uuid and event = $2::text and enabled order by created_at", [businessId, type]);
    if (!rules.length || !(await hasRules(env, businessId))) return;
    const body = typeof data === "function" ? await data() : data;
    const customerId = type === "customer.created" ? body?.id : body?.customer_id;
    if (!customerId) return;
    for (const r of rules) {
      if (r.match_text && !String(body.text || "").toLowerCase().includes(r.match_text.toLowerCase())) continue;
      let result;
      try {
        result = await applyRule(env, businessId, r, body, customerId);
      } catch (err) {
        console.error("automation rule failed", r.id, String(err?.message || err));
        result = "Failed";
      }
      if (result === "Done") await query(env, "update automation_rules set runs = runs + 1, last_run_at = now() where id = $1::uuid", [r.id]);
      await logRun(env, businessId, r.id, customerId, result);
    }
  } catch (err) {
    console.error("automation failed", type, String(err?.message || err));
  }
}
