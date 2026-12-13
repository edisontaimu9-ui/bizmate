import { query, selectOne, insertOne } from "./db.js";
import { getChannel, channelOf, needsWhatsAppNumber, recipientFor } from "./channels/index.js";
import { sendingNumberFor } from "./numberLookup.js";
import { assistantEnabled } from "./channelSettings.js";
import { answerWithAssistant } from "./inboundMessage.js";
import { pushToBusiness } from "./webpush.js";
import { customerLabel } from "./phoneMask.js";
import { stepInMinutes, stepInDecision, HANDOFF_SLACK_MS, STEP_IN_LEAD, STEP_IN_NUDGE } from "./humanState.js";
import { insertReply } from "./events.js";

// H3: a chat has been with a person for a few minutes and nobody on the team has replied. Once per
// handoff the assistant says the team is busy and, when the customer wrote more since the handoff,
// answers that too. From then on (see botAssisting in humanState.js) it keeps answering until a
// person replies. Complaints and payment or order words are never answered by the assistant: the
// team just gets a reminder. Runs on the scheduler tick; never throws.
const MAX_PER_TICK = 2; // each step-in is about 15 database and model calls; a Free plan tick allows 50

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

// Sends one text in the customer's chat. false when it cannot go (WhatsApp number not connected).
export async function sendToChat(env, businessId, conv, customer, text) {
  const channel = channelOf(conv);
  let from = null;
  if (needsWhatsAppNumber(channel)) {
    const account = await sendingNumberFor(env, businessId, conv);
    if (!account || account.status !== "connected") return false;
    from = account.phone_number_id;
  }
  await getChannel(channel).sendText(env, { businessId, to: recipientFor(conv, customer), text, from });
  return true;
}

export async function runHumanStepIn(env, { send = sendToChat, max = MAX_PER_TICK } = {}) {
  try {
    const mins = stepInMinutes(env);
    // H5: each business can switch it off or choose its own minutes (handoff_settings); $1 is the default for a business with no row.
    const rows = await query(
      env,
      "select c.* from conversations c where c.status = 'human' and c.step_in_checked_at is null and c.human_since is not null " +
        "and coalesce((select h.step_in_enabled from handoff_settings h where h.business_id = c.business_id), true) " +
        "and c.human_since < now() - (coalesce((select h.step_in_minutes from handoff_settings h where h.business_id = c.business_id), $1::int) * interval '1 minute') " +
        "and (c.last_staff_reply_at is null or c.last_staff_reply_at < c.human_since) order by c.human_since asc limit $2::int",
      [mins, max]
    );
    for (const conv of rows) {
      try {
        await stepInOne(env, conv, send);
      } catch (err) {
        console.error("step in failed", msg(err));
      }
    }
  } catch (err) {
    console.error("step in sweep failed", msg(err));
  }
}

async function stepInOne(env, conv, send) {
  // Claim it first, so two ticks can never handle the same handoff.
  const claimed = await query(
    env,
    "update conversations set step_in_checked_at = now() where id = $1::uuid and status = 'human' and step_in_checked_at is null returning id",
    [conv.id]
  );
  if (!claimed[0]) return;
  const businessId = conv.business_id;
  const customer = await selectOne(env, "customers", { id: conv.customer_id, business_id: businessId });
  const msgs = await query(
    env,
    "select id, text, created_at from messages where conversation_id = $1::uuid and sender = 'customer' order by created_at desc limit 8",
    [conv.id]
  );
  const since = Date.parse(conv.human_since);
  const thisHandoff = msgs.filter((m) => Date.parse(m.created_at) >= since - HANDOFF_SLACK_MS);
  let decision = stepInDecision({
    intent: conv.intent,
    keepHuman: conv.keep_human,
    texts: thisHandoff.map((m) => m.text),
    lastCustomerAt: msgs[0] && msgs[0].created_at,
    humanSince: conv.human_since,
  });
  const channel = channelOf(conv);
  if (decision.action === "step_in" && !(await assistantEnabled(env, businessId, channel))) {
    decision = { action: "notify", reason: "assistant is off for this channel" };
  }
  if (decision.action === "skip") return;
  if (decision.action === "notify") {
    const waited = Math.max(1, Math.round((Date.now() - since) / 60000));
    await pushToBusiness(env, businessId, {
      body: `${customerLabel(customer && customer.name, customer && customer.whatsapp_number)} has been waiting ${waited} minutes for a reply.`,
      conversationId: conv.id,
    }); // never throws
    return;
  }

  await query(env, "update conversations set bot_assist_at = now() where id = $1::uuid", [conv.id]);
  const assisting = { ...conv, bot_assist_at: new Date().toISOString() };
  const followUps = msgs.filter((m) => Date.parse(m.created_at) > since);
  let text = null;
  let stored = false;
  if (followUps.length) {
    // The customer kept writing while waiting: answer that, with the team-is-busy line in front.
    const who = channel === "whatsapp" ? (customer && customer.whatsapp_number) : `${channel}:${conv.external_id}`;
    const r = await answerWithAssistant(env, businessId, assisting, { id: msgs[0].id, text: msgs[0].text }, who, { whileWaiting: true, lead: STEP_IN_LEAD, skipMedia: true, onlyIfAnswered: true });
    if (r && r.assistantMessage) {
      text = r.assistantMessage.text;
      stored = true;
    }
  }
  if (!text) text = STEP_IN_NUDGE;
  const ok = await send(env, businessId, conv, customer, text);
  if (!ok) {
    console.error("step in: could not send to the customer", conv.id);
    return;
  }
  if (!stored) await insertReply(env, "system", { business_id: businessId, conversation_id: conv.id, sender: "assistant", text });
}
