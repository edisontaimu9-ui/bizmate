import { emitEvent } from "./webhooks.js";
import { selectMany, selectOne, insertOne, updateOne, query } from "./db.js";
import { normalizeText, matchKeywordRule } from "./keywordReply.js";
import { sourceCampaign } from "./source.js";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TAKEN = 50; // loop guard for branching
const MAX_TEXT_ANSWER = 500;
const CANCEL_WORDS = new Set(["cancel", "stop flow", "exit"]);

export function renderQuestion(step) {
  if (step.type !== "choice") return step.question;
  const lines = (step.choices || []).map((c, i) => `${i + 1}. ${c}`);
  return `${step.question}\n${lines.join("\n")}\nReply with the number.`;
}

// Pure: validate an answer for a step. Returns { value, choiceIndex } or null.
export function parseAnswer(step, text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  if (step.type === "choice") {
    const choices = step.choices || [];
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return n >= 1 && n <= choices.length ? { value: choices[n - 1], choiceIndex: n - 1 } : null;
    }
    const norm = normalizeText(raw);
    const i = choices.findIndex((c) => normalizeText(c) === norm);
    return i >= 0 ? { value: choices[i], choiceIndex: i } : null;
  }
  if (step.type === "number") {
    const cleaned = raw.replace(/,/g, "");
    return /^-?\d+(\.\d+)?$/.test(cleaned) ? { value: cleaned } : null;
  }
  return { value: raw.slice(0, MAX_TEXT_ANSWER) };
}

// Pure: index of the next step, or -1 when the flow is finished.
export function nextIndex(steps, idx, step, choiceIndex) {
  let target = idx + 1;
  if (step.type === "choice" && choiceIndex != null && step.next && step.next[String(choiceIndex)] != null) {
    target = Number(step.next[String(choiceIndex)]);
  } else if (step.type !== "choice" && step.goto != null) {
    target = Number(step.goto);
  }
  return Number.isInteger(target) && target >= 0 && target < steps.length ? target : -1;
}

const labelOf = (step, idx) => (step.label && String(step.label).trim()) || `Question ${idx + 1}`;

// Pure: points earned by one answer.
export function pointsFor(step, parsed) {
  if (step.type === "choice") return Number(step.scores?.[String(parsed.choiceIndex)]) || 0;
  if (step.type === "number" && step.score_min != null && step.score_points) {
    return Number(parsed.value) >= Number(step.score_min) ? Number(step.score_points) : 0;
  }
  return 0;
}

// Pure: hot / warm / cold from a total score. Null when scoring is off.
export function leadStatus(score, threshold) {
  if (!threshold || threshold <= 0) return null;
  if (score >= threshold) return "hot";
  return score >= threshold / 2 ? "warm" : "cold";
}

export function summarize(flowName, answers, lead) {
  const lines = Object.entries(answers).map(([k, v]) => `${k}: ${v}`);
  const head = lead ? `${lead.status.toUpperCase()} LEAD (score ${lead.score})\n` : "";
  return `${head}Completed "${flowName}"\n${lines.join("\n")}`.slice(0, 900);
}

// K2: an automation rule starts a flow. Makes the session at step 0 and returns the first question for the caller to send.
// Never starts over a flow that is already running in the chat. Returns { question, sessionId } or { skip: "<why>" }.
export async function startFlowSession(env, businessId, conversationId, flowId) {
  const flow = await selectOne(env, "flows", { id: flowId, business_id: businessId });
  if (!flow) return { skip: "flow was removed" };
  if (!flow.enabled) return { skip: "flow is switched off" };
  const steps = flow.steps || [];
  if (!steps.length) return { skip: "flow has no steps" };
  // A session nobody answered for a day is dead (handleFlow cancels it the same way). Clear it so it cannot hide the new one.
  await query(env, "update flow_sessions set status = 'cancelled', updated_at = now() where business_id = $1::uuid and conversation_id = $2::uuid and status = 'active' and updated_at <= now() - interval '24 hours'", [businessId, conversationId]);
  const [busy] = await query(env, "select 1 as x from flow_sessions where business_id = $1::uuid and conversation_id = $2::uuid and status = 'active' limit 1", [businessId, conversationId]);
  if (busy) return { skip: "a flow is already running in this chat" };
  const session = await insertOne(env, "flow_sessions", { business_id: businessId, conversation_id: conversationId, flow_id: flow.id, step_index: 0 });
  return { question: renderQuestion(steps[0]), sessionId: session.id };
}

// Returns { reply, completed? } when the flow engine handled the message, else null.
// opts.messageAt: when the customer message being handled was saved. A flow session made after that, while this very
// message was being handled, was started by an automation rule (K2): the message is not an answer to it.
export async function handleFlow(env, businessId, conversation, text, opts = {}) {
  // 1. A flow already in progress for this chat.
  const session = await selectOne(env, "flow_sessions", { conversation_id: conversation.id, status: "active" });
  if (session) {
    if (opts.messageAt && new Date(session.created_at).getTime() >= new Date(opts.messageAt).getTime()) return null;
    const age = Date.now() - new Date(session.updated_at).getTime();
    const flow = await selectOne(env, "flows", { id: session.flow_id, business_id: businessId });
    if (age > SESSION_TTL_MS || !flow || !flow.enabled) {
      await updateOne(env, "flow_sessions", { id: session.id }, { status: "cancelled", updated_at: new Date().toISOString() });
    } else {
      return continueFlow(env, businessId, conversation, flow, session, text);
    }
  }

  // 2. A trigger keyword starts a flow.
  const flows = await selectMany(env, "flows", { business_id: businessId, enabled: true }, { order: "created_at.asc" });
  if (!flows.length) return null;
  const hit = matchKeywordRule(
    flows.map((f) => ({ id: f.id, enabled: true, match_type: "contains", keywords: f.trigger_keywords })),
    text
  );
  if (!hit) return null;
  const flow = flows.find((f) => f.id === hit.id);
  const steps = flow.steps || [];
  if (!steps.length) return null;
  await insertOne(env, "flow_sessions", {
    business_id: businessId,
    conversation_id: conversation.id,
    flow_id: flow.id,
    step_index: 0,
  });
  return { reply: renderQuestion(steps[0]) };
}

async function continueFlow(env, businessId, conversation, flow, session, text) {
  const steps = flow.steps || [];
  const idx = session.step_index;
  const step = steps[idx];
  const now = new Date().toISOString();
  if (!step) {
    await updateOne(env, "flow_sessions", { id: session.id }, { status: "cancelled", updated_at: now });
    return null;
  }
  if (CANCEL_WORDS.has(normalizeText(text))) {
    await updateOne(env, "flow_sessions", { id: session.id }, { status: "cancelled", updated_at: now });
    return { reply: "Okay, cancelled. Message us any time to start again." };
  }
  const parsed = parseAnswer(step, text);
  if (!parsed) {
    const hint = step.type === "choice" ? "Please reply with one of the numbers." : step.type === "number" ? "Please reply with a number." : "Please send an answer.";
    return { reply: `Sorry, I didn't get that. ${hint}\n\n${renderQuestion(step)}` };
  }

  const answers = { ...(session.answers || {}), [labelOf(step, idx)]: parsed.value };
  const score = (session.score || 0) + pointsFor(step, parsed);
  const taken = (session.taken || 0) + 1;
  const next = taken >= MAX_TAKEN ? -1 : nextIndex(steps, idx, step, parsed.choiceIndex);

  if (next >= 0) {
    await updateOne(env, "flow_sessions", { id: session.id }, { answers, step_index: next, taken, score, updated_at: now });
    return { reply: renderQuestion(steps[next]) };
  }

  await updateOne(env, "flow_sessions", { id: session.id }, { answers, taken, score, status: "completed", updated_at: now });
  let lead = null;
  try {
    const customer = await selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId });
    const status = leadStatus(score, flow.hot_threshold);
    lead = status ? { score, status } : null;
    await updateOne(env, "customers", { id: conversation.customer_id, business_id: businessId }, {
      collected: { ...(customer?.collected || {}), ...answers },
      ...(lead ? { lead_score: score, lead_status: status, lead_flow: flow.name, lead_at: now } : {}),
    });
    await query(env, "UPDATE flows SET completions = completions + 1 WHERE id = $1", [flow.id]);
    if (lead) await emitEvent(env, businessId, "lead.captured", { customer_id: conversation.customer_id, conversation_id: conversation.id, flow: flow.name, score: lead.score, status: lead.status, answers, first_source: customer?.first_source || null, campaign: sourceCampaign(customer?.first_source, customer?.first_source_details).label || null }); // never throws (K2: first_source and campaign)
  } catch (err) {
    console.error("flow save failed", err instanceof Error ? err.message : String(err));
  }
  return { reply: flow.completion_message, completed: { flowName: flow.name, answers, lead } };
}
