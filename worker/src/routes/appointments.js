import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne, query } from "../lib/db.js";
import { sendingNumberFor } from "../lib/numberLookup.js";
import { getChannel, channelOf, recipientFor, needsWhatsAppNumber } from "../lib/channels/index.js";
import { formatSlot } from "../lib/booking.js";
import { json, HttpError } from "../lib/http.js";

const DEFAULTS = {
  enabled: false, trigger_keywords: ["appointment", "book", "booking"], work_days: [1, 2, 3, 4, 5, 6],
  open_time: "08:00", close_time: "17:00", slot_minutes: 60, days_ahead: 7, capacity: 1, tz: "Africa/Blantyre",
};
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validZone(tz) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function cleanSettings(b) {
  const d = {};
  if ("enabled" in b) {
    if (typeof b.enabled !== "boolean") throw new HttpError("enabled must be true or false", 422);
    d.enabled = b.enabled;
  }
  if ("trigger_keywords" in b) {
    const list = (Array.isArray(b.trigger_keywords) ? b.trigger_keywords : String(b.trigger_keywords).split(","))
      .map((k) => String(k).trim().toLowerCase()).filter(Boolean);
    if (!list.length || list.length > 20 || list.some((k) => k.length > 60)) throw new HttpError("Give 1 to 20 keywords", 422);
    d.trigger_keywords = [...new Set(list)];
  }
  if ("work_days" in b) {
    const days = [...new Set((b.work_days || []).map(Number))];
    if (!days.length || days.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) throw new HttpError("Pick at least one working day", 422);
    d.work_days = days;
  }
  for (const k of ["open_time", "close_time"]) {
    if (k in b) {
      if (!TIME_RE.test(String(b[k]))) throw new HttpError("Times must look like 08:00", 422);
      d[k] = b[k];
    }
  }
  for (const [k, lo, hi] of [["slot_minutes", 15, 480], ["days_ahead", 1, 30], ["capacity", 1, 20]]) {
    if (k in b) {
      const n = Number(b[k]);
      if (!Number.isInteger(n) || n < lo || n > hi) throw new HttpError(`${k} must be a whole number from ${lo} to ${hi}`, 422);
      d[k] = n;
    }
  }
  if ("tz" in b) {
    if (typeof b.tz !== "string" || !validZone(b.tz)) throw new HttpError("Unknown time zone", 422);
    d.tz = b.tz;
  }
  const open = d.open_time ?? DEFAULTS.open_time, close = d.close_time ?? DEFAULTS.close_time;
  if (("open_time" in d || "close_time" in d) && open >= close) throw new HttpError("Closing time must be after opening time", 422);
  return d;
}

// GET /api/booking-settings
export async function getBookingSettings(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const row = await selectOne(env, "booking_settings", { business_id: businessId });
  return json(row || { business_id: businessId, ...DEFAULTS });
}

// PATCH /api/booking-settings
export async function updateBookingSettings(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const data = cleanSettings(await request.json().catch(() => ({})));
  const existing = await selectOne(env, "booking_settings", { business_id: businessId });
  if (!existing) return json(await insertOne(env, "booking_settings", { business_id: businessId, ...data }), 201);
  return json(await updateOne(env, "booking_settings", { business_id: businessId }, { ...data, updated_at: new Date().toISOString() }));
}

// GET /api/appointments  (from yesterday on, soonest first)
export async function listAppointments(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const settings = await selectOne(env, "booking_settings", { business_id: businessId });
  const tz = settings?.tz || DEFAULTS.tz;
  const rows = await query(
    env,
    "SELECT a.id, a.service, a.starts_at, a.status, a.conversation_id, c.name AS customer_name, c.whatsapp_number " +
      "FROM appointments a JOIN customers c ON c.id = a.customer_id " +
      "WHERE a.business_id = $1 AND a.starts_at > now() - interval '1 day' ORDER BY a.starts_at ASC LIMIT 200",
    [businessId]
  );
  return json(rows.map((r) => ({ ...r, when: formatSlot(new Date(r.starts_at), tz) })));
}

const MESSAGES = {
  confirmed: (a, when) => `Your appointment${a.service ? " for " + a.service : ""} on ${when} is confirmed. See you then!`,
  declined: (a, when) => `Sorry, we cannot take your appointment on ${when}. Message us to pick another time.`,
  cancelled: (a, when) => `Your appointment on ${when} has been cancelled. Message us to book again.`,
};

// PATCH /api/appointments/:id { status: confirmed | declined | cancelled }
export async function updateAppointment(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const appt = await selectOne(env, "appointments", { id: params.id, business_id: businessId });
  if (!appt) throw new HttpError("Appointment not found", 404);
  const body = await request.json().catch(() => ({}));
  if (!MESSAGES[body.status]) throw new HttpError("status must be confirmed, declined or cancelled", 422);

  const updated = await updateOne(env, "appointments", { id: appt.id, business_id: businessId }, {
    status: body.status, updated_at: new Date().toISOString(),
  });

  // Tell the customer. Best effort: free-form messages only work inside the
  // 24 hour customer window, so a failure is reported but does not undo the change.
  let notified = false;
  try {
    const apptChat = appt.conversation_id
      ? await selectOne(env, "conversations", { id: appt.conversation_id, business_id: businessId })
      : null;
    const [customer, account, settings] = await Promise.all([
      selectOne(env, "customers", { id: appt.customer_id, business_id: businessId }),
      sendingNumberFor(env, businessId, apptChat), // D1c: the number the customer wrote to
      selectOne(env, "booking_settings", { business_id: businessId }),
    ]);
    if (customer && (account?.status === "connected" || !needsWhatsAppNumber(channelOf(apptChat)))) {
      const when = formatSlot(new Date(appt.starts_at), settings?.tz || DEFAULTS.tz);
      const text = MESSAGES[body.status](appt, when);
      await getChannel(channelOf(apptChat)).sendText(env, { businessId, to: recipientFor(apptChat, customer), text, from: account && account.phone_number_id });
      notified = true;
      if (appt.conversation_id) {
        await insertOne(env, "messages", { business_id: businessId, conversation_id: appt.conversation_id, sender: "owner", sent_by: uid, text });
      }
    }
  } catch (err) {
    console.error("appointment notify failed", err instanceof Error ? err.message : String(err));
  }
  return json({ ...updated, notified });
}
