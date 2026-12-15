import { gateCommerce, hasFeature } from "./planFeatures.js";
import { selectOne, selectMany, insertOne, updateOne } from "./db.js";
import { findOrCreateCustomer, findOrCreateCustomerByIdentity, findOrCreateActiveConversation } from "./conversationHelpers.js";
import { buildBusinessContext, buildSystemPrompt } from "./assistantContext.js";
import { generateAssistantReply } from "./assistantReply.js";
import { withinLimit } from "./rateLimit.js";
import { findKeywordRule, countKeywordHit } from "./keywordReply.js";
import { handleFlow } from "./flowEngine.js";
import { handleBooking } from "./bookingEngine.js";
import { handleBrowse } from "./browse.js";
import { handleOrder, handleCatalogCart } from "./orderEngine.js";
import { handleTrack } from "./orderNotify.js";
import { handleCodReply } from "./payments.js";
import { handleReorderWord } from "./followups.js";
import { pushToBusiness } from "./webpush.js";
import { money } from "./chatFormat.js";
import { normalizeText } from "./keywordReply.js";
import { autoRoute } from "./routing.js";
import { withTeamAlert, botAssisting } from "./humanState.js";
import { isKnowledgeGap, logKnowledgeGap } from "./knowledgeGaps.js";
import { DEFAULT_CHANNEL, isKnownChannel } from "./channels/index.js";
import { recordSource, runFirstMessageRules } from "./source.js";
import { assistantEnabled } from "./channelSettings.js";
import { withPurchaseHistory } from "./buyingInsights.js";
import { aiQuota, countAiReply, alertLimitReached, LIMIT_REPLY } from "./aiUsage.js";
import { emitEvent } from "./webhooks.js";
import { insertReply, noteEvent } from "./events.js";

// I3: webhook events from the chat pipeline (never throw).
const emitHandoff = (env, businessId, conversation, reason) => emitEvent(env, businessId, "handoff.requested", { conversation_id: conversation.id, customer_id: conversation.customer_id, channel: conversation.channel || "whatsapp", reason });

const MAX_HISTORY_MESSAGES = 12;
const MAX_LLM_MESSAGE_CHARS = 1500; // per history entry sent to the LLM (stored text is untouched)
const STALE_MS = 90_000; // an in-flight first attempt gets this long before a retry may take over


// Marketing consent keywords. Exact match only (after trimming and removing
// punctuation) so ordinary chat like "please don't stop" never triggers it.
const OPT_OUT_WORDS = new Set([
  "stop", "stop all", "stopall", "unsubscribe", "opt out", "optout",
  // Common opt-out button wordings (Meta suggests "Stop promotions").
  "stop promotions", "stop promotion", "stop marketing", "stop messages",
]);
const OPT_IN_WORDS = new Set(["start", "subscribe", "opt in", "optin", "start promotions"]);
export function parseConsentKeyword(text) {
  const t = String(text || "").toLowerCase().replace(/[^a-z\s]/g, "").replace(/\s+/g, " ").trim();
  if (OPT_OUT_WORDS.has(t)) return "opted_out";
  if (OPT_IN_WORDS.has(t)) return "opted_in";
  return null;
}

// Core inbound-message pipeline, shared by the real WhatsApp webhook
// (Phase 5) and the owner-facing "simulate incoming message" dev tool
// (Phase 4) — both call this so there's exactly one place that decides how
// a customer message gets persisted, when the assistant replies, and when
// handoff kicks in. Persists the customer message, respects human handoff
// (stays silent if the conversation is already in "human" status), and
// otherwise generates + persists an assistant reply, auto-switching to
// "human" if the assistant couldn't answer confidently.
//
// Idempotent on whatsappMessageId: Meta retries deliveries, so a message id
// we've already stored for this business is skipped (no second reply) — unless
// the stored message is stale (> STALE_MS), unanswered, and the conversation
// isn't in human handoff, in which case the retry resumes and replies.
//
// Does NOT send anything over WhatsApp — callers decide what to do with
// the resulting assistantMessage (the webhook sends it; simulate doesn't,
// since there's no real WhatsApp number on the other end during testing).
//
// E1: channel + externalId say where the message came from. WhatsApp is the default and keeps
// using whatsappNumber (externalId is ignored for it), so every existing caller is unchanged.
// Any other channel must pass externalId (the visitor or chat id) and have a channel adapter.
// E4: source = { type, details } from lib/source.js (an ad referral, a web page, a start link), or null.
// handoff = { reply }: hand this chat to a person at once and send that reply (used for a catalogue cart, F2b).
// F3: catalogCart = [{ id, qty }]: a cart from the WhatsApp catalogue. With ordering in chat on it becomes a cart and checkout
// questions; otherwise (or when nothing in it can be ordered) the handoff above applies.
export async function processInboundMessage(env, businessId, { whatsappNumber, customerName, text, whatsappMessageId, numberId = null, channel = DEFAULT_CHANNEL, externalId = null, source = null, handoff = null, catalogCart = null, inputKind = null }) {
  if (!isKnownChannel(channel)) throw new Error(`Unknown channel: ${channel}`);
  const isWhatsApp = channel === DEFAULT_CHANNEL;
  if (!isWhatsApp && !externalId) throw new Error("externalId is required for this channel");
  // Rate-limit key: unchanged for WhatsApp, prefixed with the channel for the others.
  const rlWho = isWhatsApp ? whatsappNumber : `${channel}:${externalId}`;
  let customerMessage = null;
  let conversation = null;
  let resumed = false;

  if (whatsappMessageId) {
    const seen = await findSeen(env, businessId, whatsappMessageId);
    if (seen) {
      // Already stored. Only continue if it was never answered (earlier
      // attempt failed after the insert); otherwise it's a plain duplicate.
      const resume = await resumableDuplicate(env, businessId, seen);
      if (!resume) return duplicateResult(seen);
      ({ conversation, customerMessage } = resume);
      resumed = true;
    }
  }

  if (!resumed) {
    const customer = isWhatsApp
      ? await findOrCreateCustomer(env, businessId, whatsappNumber, customerName || null)
      : await findOrCreateCustomerByIdentity(env, businessId, channel, externalId, customerName || null);
    conversation = await findOrCreateActiveConversation(
      env, businessId, customer.id, isWhatsApp ? numberId : null, isWhatsApp ? null : { channel, externalId }
    );

    try {
      customerMessage = await insertOne(env, "messages", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "customer",
        text,
        whatsapp_message_id: whatsappMessageId || null,
        input_kind: inputKind === "tap" || inputKind === "typed" ? inputKind : null, // J5
      });
    } catch (err) {
      // Two deliveries racing: the unique index rejects the loser, and the
      // winner is handling it. If the id now exists, it's a duplicate.
      if (whatsappMessageId) {
        const seen = await findSeen(env, businessId, whatsappMessageId);
        if (seen) return duplicateResult(seen);
      }
      throw err;
    }

    await updateOne(env, "customers", { id: customer.id }, {
      last_message_at: new Date().toISOString(),
    });
    await updateOne(env, "conversations", { id: conversation.id }, {
      last_message_preview: text.slice(0, 200),
      last_message_at: new Date().toISOString(),
    });

    await emitEvent(env, businessId, "message.received", { message_id: customerMessage.id, conversation_id: conversation.id, customer_id: customer.id, channel: conversation.channel || channel, text: String(text || "").slice(0, 1000) });

    // E4: where this customer and this chat came from (see lib/source.js).
    await recordSource(env, businessId, { customer, conversation, channel, source });
    // K2: a brand-new customer's rules that look at the source (the "new customer" event fired before the source was known). Never throws.
    await runFirstMessageRules(env, businessId, { customer, conversation, source, text });

    const consent = parseConsentKeyword(text);
    if (consent) {
      const nowIso = new Date().toISOString();
      if (consent === "opted_out") {
        await updateOne(env, "customers", { id: customer.id }, { opt_in_status: "opted_out", opted_out_at: nowIso });
      } else {
        await updateOne(env, "customers", { id: customer.id }, { opt_in_status: "opted_in", opt_in_at: nowIso, opt_in_source: "whatsapp_keyword" });
      }
      const confirmation = await insertReply(env, "system", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text:
          consent === "opted_out"
            ? "You have been unsubscribed and will no longer get marketing messages. Reply START to subscribe again."
            : "You are subscribed to updates. Reply STOP at any time to unsubscribe.",
      });
      return { conversation, customerMessage, assistantMessage: confirmation, consent };
    }
  }

  if (conversation.status === "human") {
    // H3: once the assistant has stepped in (the team was slow) it keeps answering until a person replies.
    if (!botAssisting(conversation) || !(await assistantEnabled(env, businessId, channel))) {
      return { conversation, customerMessage, assistantMessage: null };
    }
    return await answerWithAssistant(env, businessId, conversation, customerMessage, rlWho, { whileWaiting: true });
  }

  // The commerce settings, read once for everything below (ordering in chat, the product menu).
  const storedCommerce = await selectOne(env, "commerce_settings", { business_id: businessId }).catch(() => null);
  const commerceRow = await gateCommerce(env, businessId, storedCommerce); // G4b-4: no orders in the plan, no ordering or menu

  // F3: a catalogue cart becomes a cart and the checkout questions (when ordering in chat is on).
  if (catalogCart && catalogCart.length && commerceRow && commerceRow.chat_orders && (await assistantEnabled(env, businessId, channel))) {
    let cc = null;
    try {
      cc = await handleCatalogCart(env, businessId, conversation, catalogCart, commerceRow);
    } catch (err) {
      console.error("catalogue cart failed", err instanceof Error ? err.message : String(err));
    }
    if (cc) return await saveReply(env, businessId, conversation, customerMessage, cc, { orderStarted: true });
  }

  // F2b: a catalogue cart goes straight to a person, with one reply so the customer knows it arrived.
  // Until orders are placed from chat (F3) this is how a cart is handled.
  if (handoff && handoff.reply) {
    await updateOne(env, "conversations", { id: conversation.id }, { status: "human" });
    await noteEvent(env, businessId, conversation.id, "handoff", { reason: "cart" });
    await emitHandoff(env, businessId, conversation, "cart");
    const ack = await insertReply(env, "system", { business_id: businessId, conversation_id: conversation.id, sender: "assistant", text: handoff.reply });
    const ackUpdates = { last_message_preview: handoff.reply.slice(0, 200), last_message_at: new Date().toISOString() };
    await updateOne(env, "conversations", { id: conversation.id }, ackUpdates);
    const routed = await autoRoute(env, businessId, { ...conversation, ...ackUpdates, status: "human" }); // never throws
    return { conversation: routed, customerMessage, assistantMessage: ack, cartReceived: true };
  }

  // E6: the assistant is switched off for this channel (Settings > Channels). Nothing automatic
  // answers: the chat goes to a person like a handoff, so the callers alert and forward it as
  // they already do for a chat in human mode. A read problem counts as "on" (see channelSettings.js).
  if (!(await assistantEnabled(env, businessId, channel))) {
    await updateOne(env, "conversations", { id: conversation.id }, { status: "human" });
    await noteEvent(env, businessId, conversation.id, "handoff", { reason: "assistant_off" });
    await emitHandoff(env, businessId, conversation, "assistant_off");
    const afterOff = await autoRoute(env, businessId, { ...conversation, status: "human" }); // never throws
    return { conversation: afterOff, customerMessage, assistantMessage: null, assistantOff: true };
  }

  // Keyword auto-reply: a fixed answer, no LLM call. Still bounded per customer.
  if (await withinLimit(env, "RL_CUSTOMER", `${businessId}:${rlWho}`)) {
    // F3: an open ordering question (quantity, name, address, confirm) is answered first, so a word in an
    // address can never start a booking, a flow or a keyword rule by accident. Nothing happens unless a
    // question is open.
    // F7: YES or NO to the cash on delivery question (only when that question was the last thing said).
    try {
      const cod = await handleCodReply(env, businessId, conversation, text, commerceRow);
      if (cod) return await saveReply(env, businessId, conversation, customerMessage, cod, { tracked: true });
    } catch (err) {
      console.error("cod reply failed", err instanceof Error ? err.message : String(err));
    }
    let orderStep = null;
    try {
      orderStep = await handleOrder(env, businessId, conversation, text, "step", commerceRow);
    } catch (err) {
      console.error("order step failed", err instanceof Error ? err.message : String(err));
    }
    if (orderStep && !orderStep.toBrowse) return await orderReply(env, businessId, conversation, customerMessage, orderStep);
    const forceMenu = Boolean(orderStep && orderStep.toBrowse);

    // Appointment booking (a running booking chat, or a booking keyword).
    let bookingResult = null;
    try {
      if (!forceMenu) bookingResult = await handleBooking(env, businessId, conversation, text);
    } catch (err) {
      console.error("booking failed", err instanceof Error ? err.message : String(err));
    }
    if (bookingResult) {
      const assistantMessage = await insertReply(env, "booking", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: bookingResult.reply,
      });
      const updates = {
        last_message_preview: bookingResult.reply.slice(0, 200),
        last_message_at: new Date().toISOString(),
      };
      updates.intent = "booking";
      await updateOne(env, "conversations", { id: conversation.id }, updates);
      return { conversation: { ...conversation, ...updates }, customerMessage, assistantMessage, bookingRequested: bookingResult.requested || null };
    }

    const automations = await hasFeature(env, businessId, "automations"); // G4b-4: flows and keyword rules

    // Information-collection flows take priority over single keyword replies.
    let flowResult = null;
    try {
      if (!forceMenu && automations) flowResult = await handleFlow(env, businessId, conversation, text, { messageAt: customerMessage?.created_at });
    } catch (err) {
      console.error("flow failed", err instanceof Error ? err.message : String(err));
    }
    if (flowResult) {
      const assistantMessage = await insertReply(env, "flow", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: flowResult.reply,
      });
      const updates = {
        last_message_preview: flowResult.reply.slice(0, 200),
        last_message_at: new Date().toISOString(),
      };
      await updateOne(env, "conversations", { id: conversation.id }, updates);
      return { conversation: { ...conversation, ...updates }, customerMessage, assistantMessage, flowCompleted: flowResult.completed || null };
    }

    let rule = null;
    try {
      if (!forceMenu && automations) rule = await findKeywordRule(env, businessId, text);
    } catch (err) {
      console.error("keyword lookup failed", err instanceof Error ? err.message : String(err));
    }
    if (rule) {
      const assistantMessage = await insertReply(env, "keyword", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: rule.reply,
      });
      const updates = {
        last_message_preview: rule.reply.slice(0, 200),
        last_message_at: new Date().toISOString(),
      };
      if (rule.handoff) updates.status = "human";
      await updateOne(env, "conversations", { id: conversation.id }, updates);
      await countKeywordHit(env, rule.id);
      let after = { ...conversation, ...updates };
      if (rule.handoff) { await noteEvent(env, businessId, conversation.id, "handoff", { reason: "keyword_rule" }); await emitHandoff(env, businessId, conversation, "keyword_rule"); after = await autoRoute(env, businessId, after); } // never throws
      return { conversation: after, customerMessage, assistantMessage, keywordRuleId: rule.id };
    }

    // F2: product browsing (menu, categories, product details). Off until the owner turns it on, and
    // only a trigger word or a running menu is handled: everything else goes on to the assistant.
    // F5: TRACK, the customer asks where their order is (only when order updates are on).
    if (!forceMenu) {
      let tracked = null;
      try {
        tracked = await handleTrack(env, businessId, conversation, text, commerceRow);
      } catch (err) {
        console.error("track failed", err instanceof Error ? err.message : String(err));
      }
      if (tracked) return await saveReply(env, businessId, conversation, customerMessage, tracked, { tracked: true });
    }

    // F8: REORDER, the customer asks to repeat their last order (only when ordering in chat is on).
    if (!forceMenu) {
      let again = null;
      try {
        again = await handleReorderWord(env, businessId, conversation, text, commerceRow);
      } catch (err) {
        console.error("reorder failed", err instanceof Error ? err.message : String(err));
      }
      if (again) return await saveReply(env, businessId, conversation, customerMessage, again, { ordering: true });
    }

    // F3: CART and CHECKOUT (the owner's own keyword rules above win over these words).
    if (!forceMenu) {
      let orderEntry = null;
      try {
        orderEntry = await handleOrder(env, businessId, conversation, text, "entry", commerceRow);
      } catch (err) {
        console.error("order entry failed", err instanceof Error ? err.message : String(err));
      }
      if (orderEntry && !orderEntry.toBrowse) return await orderReply(env, businessId, conversation, customerMessage, orderEntry);
    }
    let browse = null;
    try {
      browse = await handleBrowse(env, businessId, conversation, forceMenu ? "menu" : text, { row: commerceRow, force: forceMenu });
    } catch (err) {
      console.error("browse failed", err instanceof Error ? err.message : String(err));
    }
    if (browse) {
      // The photo goes first, then the text with the numbers, so the numbers are the last thing on screen.
      const recommendedMedia = [];
      for (const m of browse.media || []) {
        await insertReply(env, "order", {
          business_id: businessId,
          conversation_id: conversation.id,
          sender: "assistant",
          text: m.caption,
          media_type: "image",
          media_url: m.url,
        });
        recommendedMedia.push({ url: m.url, caption: m.caption });
      }
      const assistantMessage = await insertReply(env, "order", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: browse.reply,
      });
      const updates = {
        last_message_preview: browse.reply.slice(0, 200),
        last_message_at: new Date().toISOString(),
      };
      await updateOne(env, "conversations", { id: conversation.id }, updates);
      return { conversation: { ...conversation, ...updates }, customerMessage, assistantMessage, recommendedMedia, interactive: browse.interactive || null, metaList: browse.meta || null, browsed: true };
    }
  }
  return await answerWithAssistant(env, businessId, conversation, customerMessage, rlWho);
}

// The assistant answers the chat with the model. The normal path for a chat the assistant has. H3: also used
// while the assistant helps a chat that is with a person and still waiting (whileWaiting: no status change, no
// team line, no routing), by the step-in sweep (lead: a line put in front of the answer; skipMedia: no product
// photos, because that path sends text only; onlyIfAnswered: when the model cannot answer, store and send nothing).
export async function answerWithAssistant(env, businessId, conversation, customerMessage, rlWho, { whileWaiting = false, lead = "", skipMedia = false, onlyIfAnswered = false } = {}) {
  // Abuse guard on LLM spend: one customer number can't flood a business,
  // and one business can't exceed a per-minute LLM budget. The customer
  // message is already stored; we just stay silent instead of replying.
  const allowed =
    (await withinLimit(env, "RL_CUSTOMER", `${businessId}:${rlWho}`)) &&
    (await withinLimit(env, "RL_LLM", businessId));
  if (!allowed) {
    console.error(`rate limited: business ${businessId}`);
    return { conversation, customerMessage, assistantMessage: null, rateLimited: true };
  }

  // G4b-3: the plan's AI replies for this month. At the limit the owner is told (once a month) and the chat goes to a
  // person; while a person already has the chat (whileWaiting, step-in) the assistant just stays silent. Fails open.
  const quota = await aiQuota(env, businessId);
  let context = null;
  let result;
  if (quota.limited) {
    await alertLimitReached(env, businessId, quota); // never throws
    if (whileWaiting || onlyIfAnswered) return { conversation, customerMessage, assistantMessage: null, aiLimited: true };
    result = { reply: LIMIT_REPLY, needsHuman: true, failed: true, limited: true };
  } else {
    context = await buildBusinessContext(env, businessId);
    // F11: only when the owner turned on history based recommendations: this one customer's own past items (never throws).
    const systemPrompt = await withPurchaseHistory(env, businessId, conversation, buildSystemPrompt(context));

    const history = await selectMany(
      env,
      "messages",
      { conversation_id: conversation.id },
      { order: "created_at.asc" }
    );
    const chatMessages = history.slice(-MAX_HISTORY_MESSAGES).map((m) => ({
      role: m.sender === "customer" ? "user" : "assistant",
      content: String(m.text ?? "").slice(0, MAX_LLM_MESSAGE_CHARS),
    }));

    result = await generateAssistantReply(env, { systemPrompt, messages: chatMessages });
  }
  // H6: a question the assistant could not answer is written down for the owner (never a model outage, complaint, payment or request for a person).
  if (result.needsHuman && !result.failed && customerMessage && isKnowledgeGap({ text: customerMessage.text, intent: result.intent })) {
    await logKnowledgeGap(env, businessId, { text: customerMessage.text, conversationId: conversation.id }); // never throws
  }
  if (onlyIfAnswered && result.needsHuman) return { conversation, customerMessage, assistantMessage: null, unanswered: true };
  if (!result.failed) await countAiReply(env, businessId); // G4b-3: a real model answer that is sent (never throws)

  // H2: the first time a chat goes to a person from here, the customer is told the team was alerted.
  // H3: not while the assistant is only helping a chat that is already with a person (whileWaiting).
  const alertTeam = Boolean(result.needsHuman) && !whileWaiting && !conversation.human_alerted;
  const baseReply = alertTeam ? withTeamAlert(result.reply) : result.reply;
  const replyText = lead ? `${lead}\n\n${baseReply}` : baseReply;

  const replyKind = result.limited ? "system" : result.failed ? "fallback" : "ai";
  const assistantMessage = await insertReply(env, replyKind, {
    business_id: businessId,
    conversation_id: conversation.id,
    sender: "assistant",
    text: replyText,
  });

  // Photos of recommended items (at most 2), so the customer sees what is on offer.
  // A product counts as recommended when the model listed its name (loosely: either
  // name may contain the other) or when the reply names it. WhatsApp only accepts
  // JPEG and PNG images, so other formats (WebP) are skipped.
  const recommendedMedia = [];
  if (!result.needsHuman && !skipMedia) {
    const wanted = (result.recommend || []).map(normalizeText).filter(Boolean);
    const replyNorm = ` ${normalizeText(result.reply)} `;
    const sendable = (p) =>
      p.availability === "available" &&
      typeof p.image_url === "string" &&
      /^https:\/\/.+\.(jpe?g|png)(\?.*)?$/i.test(p.image_url);
    const named = (context.products || []).filter((p) => {
      const n = normalizeText(p.name);
      if (!n) return false;
      return wanted.some((w) => w === n || w.includes(n) || n.includes(w)) || replyNorm.includes(` ${n} `);
    });
    for (const p of named) {
      if (recommendedMedia.length >= 2) break;
      if (!sendable(p)) continue;
      const price = p.price ? ` - ${p.currency || ""} ${p.price}`.replace("  ", " ") : "";
      const caption = `${p.name}${price}`.slice(0, 200);
      await insertReply(env, replyKind, {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: caption,
        media_type: "image",
        media_url: p.image_url,
      });
      recommendedMedia.push({ url: p.image_url, caption });
    }
  }

  const conversationUpdates = {
    last_message_preview: replyText.slice(0, 200),
    last_message_at: new Date().toISOString(),
  };
  if (result.intent) conversationUpdates.intent = result.intent;
  const complaintNew = result.intent === "complaint" && conversation.intent !== "complaint";
  if (result.needsHuman && !whileWaiting) conversationUpdates.status = "human";
  if (alertTeam) conversationUpdates.human_alerted = true;
  await updateOne(env, "conversations", { id: conversation.id }, conversationUpdates);
  if (conversationUpdates.status === "human") {
    const reason = result.limited ? "ai_limit" : result.failed ? "ai_failed" : result.intent === "complaint" ? "complaint" : "assistant";
    await noteEvent(env, businessId, conversation.id, "handoff", { reason });
  }
  if (alertTeam) await emitHandoff(env, businessId, conversation, "assistant"); // the first time only, like the customer notice
  let afterReply = { ...conversation, ...conversationUpdates };
  if (result.needsHuman && !whileWaiting) afterReply = await autoRoute(env, businessId, afterReply); // never throws

  return {
    conversation: afterReply,
    customerMessage,
    assistantMessage,
    recommendedMedia,
    complaintNew,
  };
}

function duplicateResult(existingMessage) {
  return { conversation: null, customerMessage: existingMessage, assistantMessage: null, duplicate: true };
}

function findSeen(env, businessId, whatsappMessageId) {
  return selectOne(env, "messages", {
    business_id: businessId,
    whatsapp_message_id: whatsappMessageId,
  });
}

// A stored customer message that never got an assistant reply (earlier
// attempt failed after the insert). Returns { conversation, customerMessage }
// to resume, or null when this is a plain duplicate.
async function resumableDuplicate(env, businessId, seen) {
  const seenAt = new Date(seen.created_at).getTime();
  if (!(Date.now() - seenAt > STALE_MS)) return null; // fresh, or unparseable → treat as in-flight
  const conversation = await selectOne(env, "conversations", {
    id: seen.conversation_id,
    business_id: businessId,
  });
  if (!conversation || conversation.status === "human") return null;
  const msgs = await selectMany(
    env,
    "messages",
    { conversation_id: seen.conversation_id },
    { order: "created_at.asc" }
  );
  const answered = msgs.some(
    (m) => m.sender === "assistant" && new Date(m.created_at).getTime() > seenAt
  );
  if (answered) return null;
  return { conversation, customerMessage: seen };
}

// F3: stores one automatic reply (text, interactive buttons or list) and returns the usual result.
async function saveReply(env, businessId, conversation, customerMessage, r, extra = {}) {
  const assistantMessage = await insertReply(env, "order", {
    business_id: businessId,
    conversation_id: conversation.id,
    sender: "assistant",
    text: r.reply,
  });
  const updates = { last_message_preview: r.reply.slice(0, 200), last_message_at: new Date().toISOString() };
  await updateOne(env, "conversations", { id: conversation.id }, updates);
  return { conversation: { ...conversation, ...updates }, customerMessage, assistantMessage, interactive: r.interactive || null, ...extra };
}

// F3: the reply to an ordering message. A placed order also alerts the team (a push now; the full
// order alerts come with F4).
async function orderReply(env, businessId, conversation, customerMessage, r) {
  const out = await saveReply(env, businessId, conversation, customerMessage, r, r.placed ? { orderPlaced: r.placed } : { ordering: true });
  if (r.placed) {
    // The Orders page opens from the tap. Owner and manager always hear it; the person the order went to also does.
    const body = `New order #${r.placed.order_no} from ${r.placed.name || "a customer"}: ${money(r.placed.total, r.placed.currency)}.`;
    await pushToBusiness(env, businessId, { body, url: "/pages/orders.html", tag: "new-order" }); // never throws
    if (r.placed.assigned_to) await pushToBusiness(env, businessId, { body, url: "/pages/orders.html", tag: "new-order", toUid: r.placed.assigned_to });
  }
  return out;
}
