import { query, selectOne, insertOne, updateOne } from "./db.js";
import { normalizePhone } from "./phone.js";
import { windowState } from "./freeMessage.js";
import { getChannel, channelOf, recipientFor, needsWhatsAppNumber } from "./channels/index.js";
import { sendingNumberFor, cleanNumberId } from "./numberLookup.js";
import { loadVerifiedTemplates } from "../routes/templates.js";
import { sendOne as sendTemplateOne } from "../routes/templateSend.js";
import { apiErr, uuidParam, clip, rejectUnknown } from "./apiV1.js";
import { externalUsage } from "./inboundHooks.js";
import { insertReply } from "./events.js";

// I4: one place that sends a message for an outside system. POST /api/v1/messages (source "api") and the
// inbound hook URL /hooks/in/<key> (source "hook") both call it, so the rules cannot drift apart:
// text only inside the 24 hour window, a template outside it (opted in customers only), never to an
// opted out customer, kept in the chat. The business always comes from the key, never from the body.
// Returns { status, body }; throws apiErr.
const MESSAGE_FIELDS = ["customer_id", "phone", "text", "template"];
const TEMPLATE_RE = /^[a-z0-9_]{1,100}$/;

function renderTemplate(bodyText, params) {
  return String(bodyText || "").replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => (params[Number(n) - 1] !== undefined ? params[Number(n) - 1] : m));
}

// The customer: by id or by phone, inside this business only. Also used by the record only events (I4c).
export async function findCustomer(env, businessId, body) {
  if (("customer_id" in body) === ("phone" in body)) throw apiErr("Name the customer with either customer_id or phone", 422);
  let customer = null;
  if ("customer_id" in body) customer = await selectOne(env, "customers", { id: uuidParam(body.customer_id, "customer_id"), business_id: businessId });
  else {
    const digits = normalizePhone(body.phone);
    if (digits.length < 9 || digits.length > 15) throw apiErr("phone must be a number with country code", 422);
    customer = await selectOne(env, "customers", { business_id: businessId, whatsapp_number: digits });
  }
  if (customer && customer.merged_into) customer = (await selectOne(env, "customers", { id: customer.merged_into, business_id: businessId })) || customer;
  if (!customer) throw apiErr("No customer found. Create it first with POST /api/v1/customers.", 404, "customer_not_found");
  return customer;
}

export async function sendExternalMessage(env, businessId, body, source = "api") {
  rejectUnknown(body, MESSAGE_FIELDS);
  const hasText = "text" in body, hasTpl = "template" in body;
  if (hasText === hasTpl) throw apiErr("Send either text or template, not both and not neither", 422);
  if (("customer_id" in body) === ("phone" in body)) throw apiErr("Name the customer with either customer_id or phone", 422);

  let text = "", tplName = "", tplLang = "", vars = [];
  if (hasText) {
    text = clip(body.text, 5000);
    if (!text) throw apiErr("text is empty", 422);
    if (text.length > 4096) throw apiErr("text is over 4096 characters", 422);
  } else {
    const t = body.template;
    if (!t || typeof t !== "object" || Array.isArray(t)) throw apiErr("template must be { name, variables?, language? }", 422);
    tplName = String(t.name ?? "").trim();
    if (!TEMPLATE_RE.test(tplName)) throw apiErr("template.name is not a valid template name", 422);
    tplLang = String(t.language ?? "").trim();
    if (tplLang && !/^[a-zA-Z_]{2,10}$/.test(tplLang)) throw apiErr("template.language is not valid", 422);
    const v = t.variables === undefined ? [] : t.variables;
    if (!Array.isArray(v) || v.length > 10) throw apiErr("template.variables must be a list of up to 10 values", 422);
    vars = v.map((x) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, 900));
    if (vars.some((x) => !x)) throw apiErr("Every template variable needs a value", 422);
  }

  const customer = await findCustomer(env, businessId, body);
  if (customer.opt_in_status === "opted_out") throw apiErr("This customer asked to stop messages", 422, "opted_out");

  const conv = (await query(env, "select * from conversations where business_id = $1::uuid and customer_id = $2::uuid order by last_message_at desc nulls last, created_at desc limit 1", [businessId, customer.id]))[0] || null;
  const channel = channelOf(conv || { channel: "whatsapp" });
  const pseudo = conv || { channel };
  if (!recipientFor(pseudo, customer)) throw apiErr("This customer has no way to be messaged (no number or chat address)", 422, "no_address");

  // I4b: the plan's daily cap on messages from outside systems (API and hooks together).
  const use = await externalUsage(env, businessId);
  if (source !== "automation" && use.limit !== null && use.used !== null && use.used >= use.limit) {
    throw apiErr(`Your ${use.plan.name} plan allows ${use.limit} messages a day from outside systems (API and hooks). It resets at midnight, Malawi time. Open Plan and billing to choose a bigger plan.`, 429, "daily_limit");
  }

  let via = "text", recorded = text, sendFail = null;
  try {
    if (needsWhatsAppNumber(channel)) {
      const account = await sendingNumberFor(env, businessId, conv);
      if (!account || account.status !== "connected") throw apiErr("No WhatsApp number is connected for this business", 409, "not_connected");
      const open = windowState(customer.last_message_at).open;
      if (hasText) {
        if (!open) throw apiErr("The 24 hour window is closed for this customer. Send an approved template instead.", 422, "window_closed");
        await getChannel(channel).sendText(env, { businessId: businessId, to: recipientFor(pseudo, customer), text, from: account.phone_number_id });
      } else {
        if (!open && customer.opt_in_status !== "opted_in") throw apiErr("Outside the 24 hour window a template can only go to customers who are opted in. Set opt_in_status to opted_in when they agreed to messages.", 422, "not_opted_in");
        let loaded;
        try { loaded = await loadVerifiedTemplates(env, businessId, cleanNumberId(account.id)); }
        catch (e) { throw apiErr(e && e.message ? String(e.message) : "Templates could not be loaded", 409, "templates_unavailable"); }
        const tpl = loaded.templates.find((t) => t.name === tplName && t.status === "APPROVED" && t.manualSendable && (!tplLang || t.language === tplLang));
        if (!tpl) throw apiErr(`Template ${tplName} is not approved for sending by API (it must be approved, with no media header and no unsupported buttons)`, 422, "template_unavailable");
        if (tpl.mediaHeader) throw apiErr(`Template ${tplName} has a media header, which the API cannot send yet`, 422, "template_unavailable");
        if (vars.length !== Number(tpl.totalVars)) throw apiErr(`Template ${tplName} needs exactly ${tpl.totalVars} variable(s)`, 422, "template_variables");
        const row = await insertOne(env, "template_sends", { business_id: businessId, customer_id: customer.id, template_name: tpl.name, language: tpl.language, status: "pending" });
        const sent = await sendTemplateOne(loaded.accessToken, loaded.phoneNumberId, customer.whatsapp_number, tpl, vars, null);
        await updateOne(env, "template_sends", { id: row.id, business_id: businessId }, sent.ok ? { status: "accepted", wamid: sent.wamid } : { status: "failed", error: String(sent.error || "").slice(0, 500) }).catch(() => {});
        if (!sent.ok) { sendFail = String(sent.error || "Meta refused the template message").slice(0, 200); throw apiErr(`Meta refused the template message: ${sendFail}`, 502, "send_failed"); }
        via = "template";
        recorded = renderTemplate(tpl.body, vars);
      }
    } else {
      if (hasTpl) throw apiErr("Templates are for WhatsApp chats. Send text to this customer.", 422, "template_not_for_channel");
      await getChannel(channel).sendText(env, { businessId: businessId, to: recipientFor(pseudo, customer), text, from: null });
    }
  } catch (err) {
    if (err && err.status) throw err;
    console.error("external message send failed", err instanceof Error ? err.message : String(err));
    throw apiErr("The message could not be sent. Check the WhatsApp connection on the WhatsApp page.", 502, "send_failed");
  }

  // Keep it in the chat. The message is already sent, so a failure here never fails the call.
  let convId = conv ? conv.id : null, messageId = null;
  try {
    if (!convId) convId = (await insertOne(env, "conversations", { business_id: businessId, customer_id: customer.id, status: "assistant" })).id;
    messageId = (await insertReply(env, "external", { business_id: businessId, conversation_id: convId, sender: "assistant", text: recorded || "", source })).id;
  } catch (err) {
    console.error("external message not kept in chat", err instanceof Error ? err.message : String(err));
  }
  return { status: 201, body: { data: { id: messageId, customer_id: customer.id, conversation_id: convId, channel, via, template: via === "template" ? tplName : null, status: "sent" } } };
}
