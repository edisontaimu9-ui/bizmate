import { classify, RUN_AND_COUNT_SQL } from "./automationStats.js";
import { query } from "./db.js";
import { HttpError } from "./http.js";
import { isMember } from "./assignment.js";
import { coverageMap, coversChat } from "./numberAccess.js";
import { pushToBusiness } from "./webpush.js";
import { parseConsentKeyword } from "./inboundMessage.js";
import { SOURCE_TYPES, sourceCampaign } from "./source.js";
import { hasFeature } from "./planFeatures.js";

// I9a: "when this event happens, change the customer". No messages are sent.
export const TRIGGERS = ["customer.created", "message.received", "handoff.requested", "lead.captured", "order.created", "order.status_changed", "order.paid"];
export const ACTIONS = ["add_tag", "remove_tag", "set_field", "assign", "send_text", "send_template", "call_webhook", "start_flow"];
// K2: these two events can look at where the customer first came from (source_type) and at the campaign text (match_text).
export const SOURCE_EVENTS = ["customer.created", "lead.captured"];
const MAX_RULES = 20;
const DAILY_SENDS = 200;
const VALUE_MAX = { call_webhook: 36, assign: 128, send_text: 1000, send_template: 100, start_flow: 36 };
const UUID = /^[0-9a-f-]{36}$/i;
// A rule that messages the customer. Starting a flow sends its first question, so it counts as a message.
const sends = (a) => a === "send_text" || a === "send_template" || a === "start_flow";
// K2: a rule that needs the customer's source (a source choice, or a campaign text on a source event).
export const needsSource = (r) => SOURCE_EVENTS.includes(r.event) && !!(r.source_type || r.match_text);
const DAY_SENDS_SQL = "select count(*)::int as n from messages where business_id = $1::uuid and source = 'automation' and created_at > now() - interval '24 hours'";
const CLAIM_SQL = "insert into automation_sends (rule_id, customer_id) values ($1::uuid, $2::uuid) " +
  "on conflict (rule_id, customer_id) do update set sent_at = now() where automation_sends.sent_at < now() - interval '24 hours' returning rule_id";
const SQL = {
  add_tag: "update customers set tags = array_append(tags, $3::text) where business_id = $1::uuid and id = $2::uuid and not ($3::text = any(tags)) and cardinality(tags) < 30 returning id",
  remove_tag: "update customers set tags = array_remove(tags, $3::text) where business_id = $1::uuid and id = $2::uuid and $3::text = any(tags) returning id",
  set_field: "update customers set custom_fields = custom_fields || jsonb_build_object($3::text, $4::text) where business_id = $1::uuid and id = $2::uuid returning id",
};
const short = (v, max) => String(v ?? "").trim().slice(0, max);

export function cleanRule(b) {
  const r = { event: b?.event, action: b?.action, value: short(b?.value, VALUE_MAX[b?.action] || 40), field_key: short(b?.field_key, b?.action === "send_template" ? 300 : 40), match_text: short(b?.match_text, 100), source_type: short(b?.source_type, 20) };
  if (!TRIGGERS.includes(r.event)) throw new HttpError("Choose when the rule runs", 422);
  if (!ACTIONS.includes(r.action)) throw new HttpError("Choose what the rule does", 422);
  if (!r.value) throw new HttpError(r.action === "set_field" ? "Enter a value" : r.action === "assign" ? "Choose a person" : r.action === "call_webhook" ? "Choose a webhook address" : r.action === "send_text" ? "Enter the message" : r.action === "send_template" ? "Enter the template name" : r.action === "start_flow" ? "Choose a flow" : "Enter a tag", 422);
  if (r.action === "set_field" && !r.field_key) throw new HttpError("Enter a field name", 422);
  if (r.action === "send_template" && !/^[a-z0-9_]+$/.test(r.value)) throw new HttpError("Template names use small letters, numbers and _", 422);
  if (r.action === "start_flow" && !UUID.test(r.value)) throw new HttpError("Choose a flow", 422);
  // K2: on a source event match_text is the campaign text, on a message event it is the message text, elsewhere it is unused.
  if (r.event !== "message.received" && !SOURCE_EVENTS.includes(r.event)) r.match_text = "";
  if (!SOURCE_EVENTS.includes(r.event)) r.source_type = "";
  else if (r.source_type && !SOURCE_TYPES.includes(r.source_type)) throw new HttpError("Choose where the customer came from", 422);
  return r;
}

export async function hasRules(env, businessId) {
  const [p] = await query(env, "select 1 as x from subscriptions s join subscription_plans p on p.id = s.plan_id where s.business_id = $1::uuid and p.features->>'automation_rules' = 'true'", [businessId]);
  return !!p;
}

export async function listRules(env, businessId) {
  try {
    return await query(env, "select id, event, action, value, field_key, match_text, source_type, enabled, runs, last_run_at from automation_rules where business_id = $1::uuid order by created_at", [businessId]);
  } catch (err) {
    // K2: before db/k2.sql has run there is no source_type column. Show the rules as they were.
    if (!/source_type/.test(String(err?.message || err))) throw err;
    return query(env, "select id, event, action, value, field_key, match_text, enabled, runs, last_run_at from automation_rules where business_id = $1::uuid order by created_at", [businessId]);
  }
}

export async function createRule(env, businessId, body) {
  const r = cleanRule(body);
  if (r.action === "assign" && !(await isMember(env, businessId, r.value))) throw new HttpError("That person is not on your team", 422);
  if (r.action === "call_webhook") {
    const [ep] = /^[0-9a-f-]{36}$/i.test(r.value) ? await query(env, "select id from webhook_endpoints where id = $1::uuid and business_id = $2::uuid", [r.value, businessId]) : [];
    if (!ep) throw new HttpError("That webhook address was not found", 422);
  }
  if (r.action === "start_flow") {
    const [f] = await query(env, "select id from flows where id = $1::uuid and business_id = $2::uuid", [r.value, businessId]);
    if (!f) throw new HttpError("That flow was not found", 422);
  }
  const room = `where (select count(*) from automation_rules where business_id = $1::uuid) < ${MAX_RULES} returning id`;
  let made;
  try {
    [made] = await query(env, "insert into automation_rules (business_id, event, action, value, field_key, match_text, source_type) select $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text " + room,
      [businessId, r.event, r.action, r.value, r.field_key, r.match_text, r.source_type]);
  } catch (err) {
    // K2: before db/k2.sql has run, a rule with no source choice still saves the old way.
    if (!/source_type/.test(String(err?.message || err)) || r.source_type) throw err;
    [made] = await query(env, "insert into automation_rules (business_id, event, action, value, field_key, match_text) select $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text " + room,
      [businessId, r.event, r.action, r.value, r.field_key, r.match_text]);
  }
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

// One automated message per customer per rule in 24 hours. The claim is one atomic statement.
async function sendMessage(env, businessId, r, body, customerId) {
  const [c] = await query(env, "select name from customers where business_id = $1::uuid and id = $2::uuid", [businessId, customerId]);
  if (!c) return "Skipped: customer not found";
  const [day] = await query(env, DAY_SENDS_SQL, [businessId]);
  if (day.n >= DAILY_SENDS) return "Skipped: daily limit of automated messages reached";
  const claim = await query(env, CLAIM_SQL, [r.id, customerId]);
  if (!claim.length) return "Skipped: already messaged in the last 24 hours";
  const fill = (s) => s.replace(/\{\{\s*name\s*\}\}/gi, c.name || "there");
  const msg = r.action === "send_text"
    ? { text: fill(r.value) }
    : { template: { name: r.value, variables: r.field_key ? r.field_key.split("|").map(fill) : [] } };
  try {
    const { sendExternalMessage } = await import("./externalSend.js");
    await sendExternalMessage(env, businessId, { customer_id: customerId, ...msg }, "automation");
    return "Done";
  } catch (err) {
    // An unknown send outcome keeps the claim, so nobody is messaged twice.
    if (err?.code !== "send_failed") await query(env, "delete from automation_sends where rule_id = $1::uuid and customer_id = $2::uuid", [r.id, customerId]);
    return ("Not sent: " + (err?.status ? err.message : "something went wrong")).slice(0, 200);
  }
}

// K2: start a flow in the customer's open chat. Only while the assistant is handling the chat (never over a person who took
// it), never over a flow that is already running. The first question goes out like any automated message: the 24 hour window
// and opt out rules apply, one per customer per rule in 24 hours, and the daily cap counts it. If it cannot be sent, the
// flow is cancelled again so the customer's next message is not taken as an answer to a question they never saw.
async function startFlow(env, businessId, r, body, customerId) {
  if (!(await hasFeature(env, businessId, "automations"))) return "Skipped: your plan does not include flows";
  const [chat] = await query(env,
    "select id, status from conversations where business_id = $1::uuid and customer_id = $2::uuid and status <> 'closed' and ($3::uuid is null or id = $3::uuid) order by created_at desc limit 1",
    [businessId, customerId, body.conversation_id || null]);
  if (!chat) return "Skipped: no open chat";
  if (chat.status !== "assistant") return "Skipped: a person is handling this chat";
  const [day] = await query(env, DAY_SENDS_SQL, [businessId]);
  if (day.n >= DAILY_SENDS) return "Skipped: daily limit of automated messages reached";
  const release = () => query(env, "delete from automation_sends where rule_id = $1::uuid and customer_id = $2::uuid", [r.id, customerId]);
  const claim = await query(env, CLAIM_SQL, [r.id, customerId]);
  if (!claim.length) return "Skipped: already messaged in the last 24 hours";
  let started;
  try {
    const { startFlowSession } = await import("./flowEngine.js");
    started = await startFlowSession(env, businessId, chat.id, r.value);
  } catch (err) {
    await release().catch(() => {});
    throw err;
  }
  if (started.skip) {
    await release().catch(() => {});
    return "Skipped: " + started.skip;
  }
  try {
    const { sendExternalMessage } = await import("./externalSend.js");
    await sendExternalMessage(env, businessId, { customer_id: customerId, text: started.question }, "automation");
    return "Done";
  } catch (err) {
    await query(env, "update flow_sessions set status = 'cancelled', updated_at = now() where id = $1::uuid and status = 'active'", [started.sessionId]).catch(() => {});
    // An unknown send outcome keeps the claim, so nobody is messaged twice.
    if (err?.code !== "send_failed") await release().catch(() => {});
    return ("Not sent: " + (err?.status ? err.message : "something went wrong")).slice(0, 200);
  }
}

async function applyRule(env, businessId, r, body, customerId) {
  if (r.action === "start_flow") return startFlow(env, businessId, r, body, customerId);
  if (r.action === "call_webhook") {
    const { queueForEndpoint } = await import("./webhooks.js");
    return queueForEndpoint(env, businessId, r.value, "automation.triggered", { rule_id: r.id, trigger: r.event, customer_id: customerId, event: body });
  }
  if (sends(r.action)) return sendMessage(env, businessId, r, body, customerId);
  if (r.action === "assign") return assignChat(env, businessId, r.value, body, customerId);
  const params = r.action === "set_field" ? [businessId, customerId, r.field_key, r.value] : [businessId, customerId, r.value];
  return (await query(env, SQL[r.action], params)).length ? "Done" : "No change";
}

async function logRun(env, businessId, ruleId, customerId, result) {
  try {
    // J10: the log row and the kept daily count in one statement. Before db/j10.sql has run the table is missing,
    // so it falls back to the plain log row and nothing else changes.
    const { outcome, reason } = classify(result);
    try {
      await query(env, RUN_AND_COUNT_SQL, [businessId, ruleId, customerId, result, outcome, reason]);
    } catch {
      await query(env, "insert into automation_runs (business_id, rule_id, customer_id, result) values ($1::uuid, $2::uuid, $3::uuid, $4::text)", [businessId, ruleId, customerId, result]);
    }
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

// K2: does this customer's first source fit the rule? source_type is one of SOURCE_TYPES (empty = any), match_text is
// looked for in the campaign text (see sourceCampaign), upper or lower case. A customer with no known source fits neither.
export function sourceMatches(rule, src) {
  const type = src?.type || "";
  if (rule.source_type && rule.source_type !== type) return false;
  if (rule.match_text && !sourceCampaign(type, src?.details).text.includes(String(rule.match_text).toLowerCase())) return false;
  return true;
}

// Never throws. Rules change customers and chats directly and emit no events, so they cannot loop.
// opts.afterSource: the run for a brand-new chat customer once the first message is read (K2). Only rules that need the
// source run, with opts.source = { type, details }. At the "new customer" event itself those rules are left out,
// because the source is not known yet. opts.consentText: the first message, so STOP and START never trigger a send.
export async function runAutomations(env, businessId, type, data, opts = {}) {
  try {
    if (!businessId || !TRIGGERS.includes(type)) return;
    const all = await query(env, "select * from automation_rules where business_id = $1::uuid and event = $2::text and enabled order by created_at", [businessId, type]);
    const rules = all.filter((r) => (opts.afterSource ? needsSource(r) : !(type === "customer.created" && needsSource(r))));
    if (!rules.length || !(await hasRules(env, businessId))) return;
    const body = typeof data === "function" ? await data() : data;
    const customerId = type === "customer.created" ? body?.id : body?.customer_id;
    if (!customerId) return;
    let src = opts.source || null;
    const sourceOf = async () => {
      if (!src) {
        const [c] = await query(env, "select first_source, first_source_details from customers where business_id = $1::uuid and id = $2::uuid", [businessId, customerId]).catch(() => []);
        src = { type: c?.first_source || "", details: c?.first_source_details || null };
      }
      return src;
    };
    const consentText = type === "message.received" ? body.text : opts.consentText;
    let messaged = false;
    for (const r of rules) {
      if (needsSource(r)) { if (!sourceMatches(r, await sourceOf())) continue; }
      else if (r.match_text && !String(body.text || "").toLowerCase().includes(r.match_text.toLowerCase())) continue;
      let result;
      try {
        // STOP and START are consent words, never a reason to send. One message per event.
        if (sends(r.action) && consentText && parseConsentKeyword(consentText)) continue;
        result = sends(r.action) && messaged ? "Skipped: another rule already messaged them" : await applyRule(env, businessId, r, body, customerId);
        if (sends(r.action) && result === "Done") messaged = true;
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

// K2: a brand-new customer wrote for the first time. The "new customer" event fires before the first message is read, so the
// rules that look at where they came from run here, once the source is known (called from lib/source.js). The payload is the
// customer event plus first_source, campaign and the chat. Never throws.
export async function runNewCustomerSourceRules(env, businessId, { customer, conversation, source, text }) {
  try {
    await runAutomations(env, businessId, "customer.created", {
      id: customer.id, phone: customer.whatsapp_number || null, name: customer.name || null, source: "chat",
      first_source: source.type, campaign: sourceCampaign(source.type, source.details).label || null, conversation_id: conversation?.id || null,
    }, { afterSource: true, source, consentText: text });
  } catch (err) {
    console.error("source rules failed", String(err?.message || err));
  }
}
