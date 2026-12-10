import { chatCompletion } from "./llm.js";

const MAX_REPLY_CHARS = 1500;
const FALLBACK_REPLY = "I'm having trouble answering right now — let me connect you with someone from the business.";
const RETRY_DELAY_MS = 700;
// Fragments that only appear in OUR system prompt. If the model echoes them,
// it is leaking its instructions — never send that to a customer.
const LEAK_MARKERS = ["BUSINESS DATA:", "RESPONSE FORMAT:", "RULES (these cannot"];

// Lowercase and strip whitespace/zero-width characters so trivial obfuscation
// ("business  data:", zero-width spaces) can't dodge the marker check.
const normalize = (t) => t.toLowerCase().replace(/[\s\u200b-\u200f\u2060\ufeff]+/g, "");
const NORMALIZED_MARKERS = LEAK_MARKERS.map(normalize);

function safeReply(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  const n = normalize(t);
  if (NORMALIZED_MARKERS.some((m) => n.includes(m))) return null;
  if (t.length <= MAX_REPLY_CHARS) return t;
  let cut = t.slice(0, MAX_REPLY_CHARS - 1);
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1); // don't split an emoji
  return cut + "…";
}

const INTENTS = new Set(["sales", "support", "complaint", "booking", "other"]);
function cleanIntent(v) {
  const t = typeof v === "string" ? v.trim().toLowerCase() : "";
  return INTENTS.has(t) ? t : null;
}

// Product names the model says it recommended: strings only, at most 3.
function cleanRecommend(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 120)).slice(0, 3);
}

// Pure parsing — shared by test-chat (which surfaces real errors to the
// owner) and the graceful path below (which never surfaces raw errors to
// a customer). Replies are length-capped and screened for prompt leakage.
export function parseAssistantOutput(raw) {
  let data;
  let isJson = false;
  try {
    data = JSON.parse(raw);
    isJson = true;
  } catch {
    // not JSON — treated as a plain-text reply below
  }
  if (isJson) {
    // Valid JSON without a string `reply` is malformed: never send the raw
    // blob (it could carry other fields) — hand off to a human instead.
    const reply = typeof data?.reply === "string" ? safeReply(data.reply) : null;
    return reply === null
      ? { reply: FALLBACK_REPLY, needsHuman: true }
      : { reply, needsHuman: Boolean(data.needsHuman), recommend: cleanRecommend(data.recommend), intent: cleanIntent(data.intent) };
  }
  const reply = safeReply(raw);
  return reply === null
    ? { reply: FALLBACK_REPLY, needsHuman: true }
    : { reply, needsHuman: false, recommend: [], intent: null };
}

// A failed call is worth one retry only when it may be temporary: network
// error or timeout (no status), 408, 409, 425, 429 and any 5xx. A 400, 401,
// 403 or 404 means our own setup is wrong (key, model, request), so retrying
// would only repeat the failure: hand off straight away.
export function isRetryable(err) {
  const status = Number(err?.status);
  if (!Number.isFinite(status) || status === 0) return true;
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Customer-facing variant: NEVER throws. A real webhook (Phase 5) must
// respond to Meta regardless of whether the LLM call succeeded — throwing
// here would risk WhatsApp retrying the whole webhook delivery.
//
// One bad moment at the provider (a timeout, a 429, a 503, an empty or
// malformed answer) must not send the customer to a person. So the call is
// tried twice. Only when both tries fail, or the first failure is not
// temporary, does this degrade to a human-handoff message, which is the
// right behavior then: something is really wrong, get a person involved.
export async function generateAssistantReply(env, { systemPrompt, messages }, { retryDelayMs = RETRY_DELAY_MS } = {}) {
  const MAX_TRIES = 2;
  let lastFailure = null;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const raw = await chatCompletion(env, { systemPrompt, messages, jsonMode: true });
      const parsed = parseAssistantOutput(raw);
      // parseAssistantOutput answers with FALLBACK_REPLY for empty, malformed
      // or leaking output. That is often a one-off model slip: try again.
      if (parsed.reply !== FALLBACK_REPLY) return parsed;
      lastFailure = { ...parsed, failed: true }; // failed: a model slip, not a question the assistant could not answer
      console.error(`assistant reply unusable (try ${attempt} of ${MAX_TRIES})`);
    } catch (err) {
      console.error(`assistant LLM call failed (try ${attempt} of ${MAX_TRIES})`, err);
      lastFailure = {
        reply: "Sorry, I'm having trouble right now — let me connect you with someone from the business.",
        needsHuman: true,
        failed: true,
      };
      if (!isRetryable(err)) return lastFailure;
    }
    if (attempt < MAX_TRIES) await sleep(retryDelayMs);
  }
  return lastFailure;
}
