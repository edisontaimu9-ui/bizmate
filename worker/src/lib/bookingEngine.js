import { selectOne, selectMany, insertOne, updateOne, query } from "./db.js";
import { normalizeText, matchKeywordRule } from "./keywordReply.js";
import { availableDays, formatSlot, timeLabel } from "./booking.js";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_LIST = 9;

export async function getBookingSettings(env, businessId) {
  return selectOne(env, "booking_settings", { business_id: businessId });
}

async function takenSlots(env, businessId) {
  const rows = await query(
    env,
    "SELECT starts_at FROM appointments WHERE business_id = $1 AND status IN ('pending','confirmed') AND starts_at > now()",
    [businessId]
  );
  return rows.map((r) => r.starts_at);
}

const numbered = (items) => items.map((x, i) => `${i + 1}. ${x}`).join("\n");

function pick(text, count) {
  const n = Number(String(text).trim());
  return Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : null;
}

async function askDay(env, businessId, settings, sessionId, data) {
  const days = availableDays(settings, await takenSlots(env, businessId)).slice(0, MAX_LIST);
  if (!days.length) {
    await updateOne(env, "booking_sessions", { id: sessionId }, { status: "cancelled", updated_at: new Date().toISOString() });
    return { reply: "Sorry, there are no free times in the next few days. Please message us and we will help you." };
  }
  await updateOne(env, "booking_sessions", { id: sessionId }, {
    state: "day",
    data: { ...data, days: days.map((d) => ({ key: d.key, label: d.label, slots: d.slots.map((s) => s.toISOString()) })) },
    updated_at: new Date().toISOString(),
  });
  return { reply: `Which day suits you?\n${numbered(days.map((d) => d.label))}\nReply with the number, or CANCEL.` };
}

// Returns { reply, requested? } when the booking engine handled the message, else null.
export async function handleBooking(env, businessId, conversation, text) {
  const settings = await getBookingSettings(env, businessId);
  if (!settings || !settings.enabled) return null;
  const now = new Date().toISOString();

  const session = await selectOne(env, "booking_sessions", { conversation_id: conversation.id, status: "active" });
  if (session) {
    if (Date.now() - new Date(session.updated_at).getTime() > SESSION_TTL_MS) {
      await updateOne(env, "booking_sessions", { id: session.id }, { status: "cancelled", updated_at: now });
    } else {
      return continueBooking(env, businessId, conversation, settings, session, text);
    }
  }

  // Do not interrupt a running info-collection flow.
  const flowActive = await selectOne(env, "flow_sessions", { conversation_id: conversation.id, status: "active" });
  if (flowActive) return null;

  const hit = matchKeywordRule([{ id: 1, enabled: true, match_type: "contains", keywords: settings.trigger_keywords }], text);
  if (!hit) return null;

  const services = await selectMany(env, "products", { business_id: businessId, enabled: true, type: "service" }, { order: "created_at.asc" });
  const created = await insertOne(env, "booking_sessions", { business_id: businessId, conversation_id: conversation.id });
  if (services.length) {
    const names = services.slice(0, MAX_LIST).map((s) => s.name);
    await updateOne(env, "booking_sessions", { id: created.id }, { state: "service", data: { services: names } });
    return { reply: `Happy to book you in. Which service?\n${numbered(names)}\nReply with the number, or CANCEL.` };
  }
  return askDay(env, businessId, settings, created.id, { service: "" });
}

async function continueBooking(env, businessId, conversation, settings, session, text) {
  const now = new Date().toISOString();
  const data = session.data || {};
  if (normalizeText(text) === "cancel") {
    await updateOne(env, "booking_sessions", { id: session.id }, { status: "cancelled", updated_at: now });
    return { reply: "Okay, cancelled. Message us any time to book again." };
  }

  if (session.state === "service") {
    const i = pick(text, (data.services || []).length);
    if (i == null) return { reply: `Please reply with one of the numbers.\n${numbered(data.services || [])}` };
    return askDay(env, businessId, settings, session.id, { service: data.services[i] });
  }

  if (session.state === "day") {
    const i = pick(text, (data.days || []).length);
    if (i == null) return { reply: `Please reply with one of the numbers.\n${numbered((data.days || []).map((d) => d.label))}` };
    const day = data.days[i];
    const slots = day.slots.slice(0, MAX_LIST);
    await updateOne(env, "booking_sessions", { id: session.id }, {
      state: "time", data: { ...data, chosen: { key: day.key, label: day.label, slots } }, updated_at: now,
    });
    return { reply: `What time on ${day.label}?\n${numbered(slots.map((s) => timeLabel(new Date(s), settings.tz)))}\nReply with the number, or CANCEL.` };
  }

  if (session.state === "time") {
    const chosen = data.chosen || { slots: [] };
    const i = pick(text, chosen.slots.length);
    if (i == null) return { reply: `Please reply with one of the numbers.\n${numbered(chosen.slots.map((s) => timeLabel(new Date(s), settings.tz)))}` };
    const at = new Date(chosen.slots[i]);

    // Re-check availability: another customer may have taken it meanwhile.
    const taken = (await takenSlots(env, businessId)).filter((t) => new Date(t).getTime() === at.getTime()).length;
    if (taken >= settings.capacity) {
      return askDay(env, businessId, settings, session.id, { service: data.service || "" }).then((r) => ({
        reply: `Sorry, that time was just taken.\n\n${r.reply}`,
      }));
    }

    await insertOne(env, "appointments", {
      business_id: businessId,
      customer_id: conversation.customer_id,
      conversation_id: conversation.id,
      service: data.service || "",
      starts_at: at.toISOString(),
    });
    await updateOne(env, "booking_sessions", { id: session.id }, { status: "completed", updated_at: now });
    const when = formatSlot(at, settings.tz);
    return {
      reply: `Thanks! We have noted ${data.service ? data.service + " on " : ""}${when}. We will confirm shortly.`,
      requested: { service: data.service || "", when },
    };
  }

  await updateOne(env, "booking_sessions", { id: session.id }, { status: "cancelled", updated_at: now });
  return null;
}
