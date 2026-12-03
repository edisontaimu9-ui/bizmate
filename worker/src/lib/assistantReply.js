import { chatCompletion } from "./llm.js";

const MAX_REPLY_CHARS = 1500;
const FALLBACK_REPLY = "I'm having trouble answering right now — let me connect you with someone from the business.";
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

// Customer-facing variant: NEVER throws. A real webhook (Phase 5) must
// respond to Meta regardless of whether the LLM call succeeded — throwing
// here would risk WhatsApp retrying the whole webhook delivery. On failure,
// this degrades to a human-handoff message instead, which is exactly the
// right behavior anyway: something's wrong, get a person involved.
export async function generateAssistantReply(env, { systemPrompt, messages }) {
  let raw;
  try {
    raw = await chatCompletion(env, { systemPrompt, messages, jsonMode: true });
  } catch (err) {
    console.error(err);
    return {
      reply: "Sorry, I'm having trouble right now — let me connect you with someone from the business.",
      needsHuman: true,
    };
  }
  return parseAssistantOutput(raw);
}
