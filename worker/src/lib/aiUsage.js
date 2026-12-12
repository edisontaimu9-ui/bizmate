import { query } from "./db.js";
import { planFor, limitOf } from "./planLimits.js";
import { ownerNote } from "./billing.js";
import { sendOwnerNotice } from "./ownerRelay.js";

// G4b-3: AI replies per month. A reply counts when the model wrote an answer that is sent to a
// customer (answerWithAssistant and the H3 step-in). Test Chat, keyword rules, flows, menus and
// order steps are not counted. The month is the UTC calendar month; unused replies do not carry
// over. At the limit the chat goes to a person (normal handoff) and the owner is told once a
// month. Everything here fails open: an error never stops a customer being answered.

export const LIMIT_REPLY = "Thanks for your message. Someone from the business will reply to you soon.";

export function monthStart(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

// { limited: false } or { limited: true, used, limit, plan }
export async function aiQuota(env, businessId, now = new Date()) {
  try {
    const plan = await planFor(env, businessId);
    const limit = limitOf(plan, "ai_replies");
    if (limit === null) return { limited: false };
    const rows = await query(env, "SELECT replies FROM ai_usage WHERE business_id = $1 AND month = $2", [businessId, monthStart(now)]);
    const used = Number((rows[0] && rows[0].replies) || 0);
    return used >= limit ? { limited: true, used, limit, plan } : { limited: false, used, limit };
  } catch (err) {
    console.error("AI quota check failed, not limiting:", err instanceof Error ? err.message : String(err));
    return { limited: false };
  }
}

// One more reply used. Atomic upsert. Never throws.
export async function countAiReply(env, businessId, now = new Date()) {
  try {
    await query(
      env,
      `INSERT INTO ai_usage (business_id, month, replies) VALUES ($1, $2, 1)
       ON CONFLICT (business_id, month) DO UPDATE SET replies = ai_usage.replies + 1, updated_at = now()`,
      [businessId, monthStart(now)]
    );
  } catch (err) {
    console.error("AI reply count failed:", err instanceof Error ? err.message : String(err));
  }
}

export function limitAlertText(planName, limit) {
  return `Your ${planName} plan's ${limit} AI replies for this month are used up. Customer questions now go to your team until next month. Open Plan and billing to choose a bigger plan.`;
}

// The owner alert, once per business per month: the claim is one statement, so two chats at the
// same moment cannot both send it. Push, plus a WhatsApp line to the owner's number. Never throws.
export async function alertLimitReached(env, businessId, q, now = new Date()) {
  try {
    const claimed = await query(
      env,
      `INSERT INTO ai_usage (business_id, month, replies, limit_alerted_at) VALUES ($1, $2, 0, now())
       ON CONFLICT (business_id, month) DO UPDATE SET limit_alerted_at = now()
       WHERE ai_usage.limit_alerted_at IS NULL RETURNING business_id`,
      [businessId, monthStart(now)]
    );
    if (!claimed[0]) return false;
    const text = limitAlertText(q.plan.name, q.limit);
    await ownerNote(env, businessId, text, "ai-limit");
    await sendOwnerNotice(env, businessId, "BizMate billing", text);
    return true;
  } catch (err) {
    console.error("AI limit alert failed:", err instanceof Error ? err.message : String(err));
    return false;
  }
}

// For the bell (owner only): derived from the row, nothing else stored.
export async function aiLimitBellAlert(env, businessId, now = new Date()) {
  try {
    const rows = await query(
      env,
      `SELECT to_char(u.limit_alerted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
         FROM ai_usage u WHERE u.business_id = $1 AND u.month = $2 AND u.limit_alerted_at IS NOT NULL`,
      [businessId, monthStart(now)]
    );
    if (!rows[0]) return [];
    return [{ kind: "billing", title: "AI replies used up for this month", detail: "Customer questions go to your team until next month. Choose a bigger plan in Plan and billing for more.", at: rows[0].at, href: "billing.html" }];
  } catch (err) {
    console.error("AI limit bell failed:", err instanceof Error ? err.message : String(err));
    return [];
  }
}
