import { query } from "./db.js";
import { HttpError } from "./http.js";

// I9a: "when this event happens, change the customer". No messages are sent.
export const TRIGGERS = ["customer.created", "message.received", "handoff.requested", "lead.captured", "order.created", "order.status_changed", "order.paid"];
export const ACTIONS = ["add_tag", "remove_tag", "set_field"];
const MAX_RULES = 20;
const SQL = {
  add_tag: "update customers set tags = array_append(tags, $3::text) where business_id = $1::uuid and id = $2::uuid and not ($3::text = any(tags)) and cardinality(tags) < 30 returning id",
  remove_tag: "update customers set tags = array_remove(tags, $3::text) where business_id = $1::uuid and id = $2::uuid and $3::text = any(tags) returning id",
  set_field: "update customers set custom_fields = custom_fields || jsonb_build_object($3::text, $4::text) where business_id = $1::uuid and id = $2::uuid returning id",
};
const short = (v, max) => String(v ?? "").trim().slice(0, max);

export function cleanRule(b) {
  const r = { event: b?.event, action: b?.action, value: short(b?.value, 40), field_key: short(b?.field_key, 40), match_text: short(b?.match_text, 100) };
  if (!TRIGGERS.includes(r.event)) throw new HttpError("Choose when the rule runs", 422);
  if (!ACTIONS.includes(r.action)) throw new HttpError("Choose what the rule does", 422);
  if (!r.value) throw new HttpError(r.action === "set_field" ? "Enter a value" : "Enter a tag", 422);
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
  const [made] = await query(env,
    "insert into automation_rules (business_id, event, action, value, field_key, match_text) select $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text " +
    `where (select count(*) from automation_rules where business_id = $1::uuid) < ${MAX_RULES} returning id`,
    [businessId, r.event, r.action, r.value, r.field_key, r.match_text]);
  if (!made) throw new HttpError(`You can have up to ${MAX_RULES} rules`, 409);
  return made;
}

// Never throws. Rules change customers directly and emit no events, so they cannot loop.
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
      const params = r.action === "set_field" ? [businessId, customerId, r.field_key, r.value] : [businessId, customerId, r.value];
      const changed = await query(env, SQL[r.action], params);
      if (changed.length) await query(env, "update automation_rules set runs = runs + 1, last_run_at = now() where id = $1::uuid", [r.id]);
    }
  } catch (err) {
    console.error("automation failed", type, String(err?.message || err));
  }
}
