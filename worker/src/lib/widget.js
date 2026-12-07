import { query } from "./db.js";
import { HttpError } from "./http.js";
import { extractChoices } from "./quickChoices.js";

// E2: pure helpers and settings access for the website chat widget.

export const KEY_RE = /^wk_[a-f0-9]{24}$/;
export const VISITOR_RE = /^[A-Za-z0-9_-]{24,64}$/;
export const MID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_TEXT = 1000;
const HEX = /^#[0-9a-f]{6}$/i;

export function newPublicKey() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return "wk_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// The visitor secret never leaves the browser and the database: chats and identities are keyed by
// a hash of it (and the business), so rows that staff can see do not let anyone read the chat.
export async function visitorExternalId(businessId, visitor) {
  const data = new TextEncoder().encode(`web:${businessId}:${visitor}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Settings of an enabled widget by its public key. Anything else is "not available".
export async function loadWidget(env, key) {
  if (!KEY_RE.test(String(key || ""))) throw new HttpError("Chat is not available", 404);
  const rows = await query(env, "select * from widget_settings where public_key = $1 and enabled", [key]);
  if (!rows[0]) throw new HttpError("Chat is not available", 404);
  return rows[0];
}

// hours = null (always open) or { days: [1..7, 1 = Monday], start: "HH:MM", end: "HH:MM" }.
export function isOpenNow(hours, tz, now = new Date()) {
  if (!hours || !Array.isArray(hours.days)) return true;
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz || "UTC", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  } catch {
    return true;
  }
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  const dayNo = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[get("weekday")];
  const mins = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  if (!hours.days.includes(dayNo)) return false;
  return mins >= toMin(hours.start) && mins < toMin(hours.end);
}

// What the widget page may know. No ids, no origins list.
export function publicConfig(w, now = new Date()) {
  return {
    title: w.title,
    color: w.color,
    greeting: w.greeting,
    offline_message: w.offline_message,
    ask_contact: Boolean(w.ask_contact),
    open: isOpenNow(w.hours, w.tz, now),
  };
}

// A visitor's contact: an email or a phone number, else nothing.
export function parseContact(raw) {
  const v = String(raw ?? "").trim().slice(0, 120);
  if (!v) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return { key: "email", value: v.toLowerCase() };
  const digits = v.replace(/\D/g, "");
  if (/^[\d\s+()-]+$/.test(v) && digits.length >= 7 && digits.length <= 15) return { key: "phone", value: v };
  return null;
}

export function cleanName(raw) {
  const v = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  return v || null;
}

export function cleanText(raw) {
  if (typeof raw !== "string") throw new HttpError("text is required", 422);
  const t = raw.trim();
  if (!t) throw new HttpError("text is required", 422);
  if (t.length > MAX_TEXT) throw new HttpError(`Messages can be at most ${MAX_TEXT} characters`, 422);
  return t;
}

// A stored message as the visitor's browser gets it.
export function widgetMessage(m) {
  const out = {
    id: m.id,
    from: m.sender === "customer" ? "visitor" : m.sender === "assistant" ? "bot" : "staff",
    text: m.text,
    at: m.created_at,
  };
  if (m.media_url && /^https:\/\//i.test(m.media_url)) {
    out.media = { type: m.media_type || "document", url: m.media_url };
  }
  // E6b: a numbered question from the assistant also comes with tap buttons ([{ label, value }]).
  // The numbered text stays in the message, so a page that ignores "choices" still works.
  if (out.from === "bot") {
    const choices = extractChoices(m.text);
    if (choices) out.choices = choices;
  }
  return out;
}

// Origins for frame-ancestors: https://example.com or https://*.example.com (http allowed for localhost only).
const ORIGIN_RE = /^https?:\/\/(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;
export function cleanOrigins(list) {
  if (!Array.isArray(list)) throw new HttpError("allowed_origins must be a list", 422);
  const out = [];
  for (const raw of list) {
    let v = String(raw ?? "").trim().replace(/\/+$/, "").toLowerCase();
    if (!v) continue;
    if (!/^https?:\/\//.test(v)) v = "https://" + v;
    if (!ORIGIN_RE.test(v)) throw new HttpError(`"${raw}" is not a website address like https://www.example.com`, 422);
    if (v.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(v)) {
      throw new HttpError("Use https:// for your website (http is only allowed for localhost)", 422);
    }
    if (!out.includes(v)) out.push(v);
  }
  if (out.length > 10) throw new HttpError("At most 10 websites", 422);
  return out;
}

export function cleanHours(h) {
  if (h === null) return null;
  if (!h || typeof h !== "object" || !Array.isArray(h.days)) throw new HttpError("hours must be empty or { days, start, end }", 422);
  const days = [...new Set(h.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort();
  if (!days.length) throw new HttpError("Pick at least one day for opening hours", 422);
  const t = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!t.test(String(h.start)) || !t.test(String(h.end))) throw new HttpError("Opening hours must look like 08:00", 422);
  if (h.start >= h.end) throw new HttpError("Closing time must be after opening time", 422);
  return { days, start: h.start, end: h.end };
}

export function cleanSettings(body) {
  const d = {};
  const str = (k, max, min = 1) => {
    if (!(k in body)) return;
    const v = typeof body[k] === "string" ? body[k].trim() : "";
    if (v.length < min) throw new HttpError(`${k.replace("_", " ")} is required`, 422);
    if (v.length > max) throw new HttpError(`${k.replace("_", " ")} can be at most ${max} characters`, 422);
    d[k] = v;
  };
  str("title", 40);
  str("greeting", 200);
  str("offline_message", 300);
  if ("color" in body) {
    if (typeof body.color !== "string" || !HEX.test(body.color)) throw new HttpError("color must look like #0f7a6e", 422);
    d.color = body.color.toLowerCase();
  }
  for (const k of ["enabled", "ask_contact"]) {
    if (k in body) {
      if (typeof body[k] !== "boolean") throw new HttpError(`${k} must be true or false`, 422);
      d[k] = body[k];
    }
  }
  if ("allowed_origins" in body) d.allowed_origins = cleanOrigins(body.allowed_origins);
  if ("hours" in body) d.hours = cleanHours(body.hours);
  if ("tz" in body) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: String(body.tz) });
    } catch {
      throw new HttpError("That time zone is not valid", 422);
    }
    d.tz = String(body.tz);
  }
  return d;
}
