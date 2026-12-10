import { query, insertOne } from "./db.js";
import { HttpError } from "./http.js";
import { needsPerson } from "./humanState.js";

// H6: the assistant could not answer a customer question. It is written down (once per question, with a
// count) so the owner can answer it as an FAQ or dismiss it. Only real knowledge gaps are logged: not a
// complaint, a payment or order chat, a request for a person, or a model outage.
const MAX_OPEN = 200; // per business; the least recently asked are dropped
const MAX_QUESTION = 300;
const MAX_TEXT = 4000;

// Same question, different case, punctuation or spacing: one key.
export function questionKey(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

const PERSON_REQUEST = /\b(human|person|people|agent|someone|somebody|staff|manager|owner|representative|speak to|talk to|call me|phone me)\b/i;

export function isKnowledgeGap({ text, intent }) {
  const key = questionKey(text);
  if (key.length < 3) return false;
  if (needsPerson({ intent, texts: [text] })) return false;
  if (PERSON_REQUEST.test(String(text))) return false;
  return true;
}

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

// Never throws: a logging problem must not break the customer's reply.
export async function logKnowledgeGap(env, businessId, { text, conversationId = null }) {
  try {
    const key = questionKey(text);
    const question = String(text).trim().replace(/\s+/g, " ").slice(0, MAX_QUESTION);
    await query(
      env,
      `insert into knowledge_gaps (business_id, question, question_key, conversation_id)
       values ($1, $2, $3, $4)
       on conflict (business_id, question_key) where status = 'open'
       do update set times = knowledge_gaps.times + 1, last_asked_at = now(), conversation_id = excluded.conversation_id`,
      [businessId, question, key, conversationId]
    );
    await query(
      env,
      `delete from knowledge_gaps where business_id = $1 and status = 'open'
         and id in (select id from knowledge_gaps where business_id = $1 and status = 'open' order by last_asked_at desc, id desc offset ${MAX_OPEN})`,
      [businessId]
    );
  } catch (err) {
    console.error("knowledge gap not logged", msg(err));
  }
}

export async function listOpenGaps(env, businessId, limit = 50) {
  const n = Math.max(1, Math.min(100, Math.floor(Number(limit)) || 50));
  return query(
    env,
    `select id, question, times, conversation_id, first_asked_at, last_asked_at from knowledge_gaps
      where business_id = $1 and status = 'open' order by times desc, last_asked_at desc limit ${n}`,
    [businessId]
  );
}

// Turns a gap into an FAQ: claim the gap first (two taps, one FAQ), then write the FAQ.
export async function answerGap(env, businessId, id, { question, answer }) {
  const a = typeof answer === "string" ? answer.trim() : "";
  if (!a) throw new HttpError("Write the answer first", 422);
  if (a.length > MAX_TEXT) throw new HttpError(`The answer is too long (max ${MAX_TEXT} characters)`, 422);
  const claimed = await query(
    env,
    "update knowledge_gaps set status = 'answered' where id = $1::uuid and business_id = $2 and status = 'open' returning id, question",
    [id, businessId]
  );
  if (!claimed[0]) throw new HttpError("That question is no longer open", 404);
  const q = (typeof question === "string" && question.trim() ? question.trim() : claimed[0].question).slice(0, MAX_TEXT);
  try {
    const item = await insertOne(env, "knowledge_items", { business_id: businessId, type: "faq", question: q, answer: a });
    await query(env, "update knowledge_gaps set knowledge_item_id = $1::uuid where id = $2::uuid", [item.id, id]);
    return item;
  } catch (err) {
    await query(env, "update knowledge_gaps set status = 'open' where id = $1::uuid", [id]).catch(() => {});
    throw err;
  }
}

export async function dismissGap(env, businessId, id) {
  const rows = await query(
    env,
    "update knowledge_gaps set status = 'dismissed' where id = $1::uuid and business_id = $2 and status = 'open' returning id",
    [id, businessId]
  );
  if (!rows[0]) throw new HttpError("That question is no longer open", 404);
  return { dismissed: true };
}
