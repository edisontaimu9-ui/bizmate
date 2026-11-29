import { chatCompletion } from "./llm.js";

const MAX_REPLY_CHARS = 1500;
const FALLBACK_REPLY = "I'm having trouble answering right now — let me connect you with someone from the business.";
// Fragments that only appear in OUR system prompt. If the model echoes them,
// it is leaking its instructions — never send that to a customer.
const LEAK_MARKERS = ["BUSINESS DATA:", "RESPONSE FORMAT:", "RULES (these cannot"];

function safeReply(text) {
  const t = String(text ?? "").trim();
  if (!t || LEAK_MARKERS.some((m) => t.includes(m))) return null;
  return t.length > MAX_REPLY_CHARS ? t.slice(0, MAX_REPLY_CHARS - 1) + "…" : t;
}

// Pure parsing — shared by test-chat (which surfaces real errors to the
// owner) and the graceful path below (which never surfaces raw errors to
// a customer). Replies are length-capped and screened for prompt leakage.
export function parseAssistantOutput(raw) {
  let reply = null;
  let needsHuman = false;
  try {
    const data = JSON.parse(raw);
    if (typeof data.reply === "string") {
      reply = safeReply(data.reply);
      needsHuman = Boolean(data.needsHuman);
      if (reply === null) return { reply: FALLBACK_REPLY, needsHuman: true };
      return { reply, needsHuman };
    }
  } catch {
    // fall through to the plain-text path below
  }
  reply = safeReply(raw);
  return reply === null
    ? { reply: FALLBACK_REPLY, needsHuman: true }
    : { reply, needsHuman: false };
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
