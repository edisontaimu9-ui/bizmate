import { query } from "./db.js";

// E4: where a customer first came from. Four kinds:
//   whatsapp_ad    a click-to-WhatsApp ad or post (Meta sends a "referral" with the first message)
//   website        the website chat widget (page, landing page, referrer, UTM parameters)
//   telegram_link  a t.me/<bot>?start=<code> link
//   direct         anything else (the customer wrote to the number or bot by themselves)
// A source is { type, details }. Details from a customer's browser are untrusted: every value is
// cut to a short length and URLs are parsed, never kept as given.

export const SOURCE_TYPES = ["whatsapp_ad", "website", "telegram_link", "direct"];
const DIRECT = { type: "direct", details: null };

function str(v, max) {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim() : "";
  return s ? s.slice(0, max) : undefined;
}

function compact(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") out[k] = v;
  return out;
}

// A page address kept as origin + path + query (no fragment, no credentials), or undefined.
function cleanUrl(v) {
  const s = str(v, 600);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    u.hash = "";
    u.username = "";
    u.password = "";
    return u.toString().slice(0, 300);
  } catch {
    return undefined;
  }
}

function utmOf(url) {
  if (!url) return {};
  try {
    const p = new URL(url).searchParams;
    return compact({
      source: str(p.get("utm_source"), 60),
      medium: str(p.get("utm_medium"), 60),
      campaign: str(p.get("utm_campaign"), 80),
      content: str(p.get("utm_content"), 80),
      term: str(p.get("utm_term"), 80),
    });
  } catch {
    return {};
  }
}

// A WhatsApp message's referral object (only the first message after an ad click has one).
export function whatsappSource(message) {
  const r = message && message.referral;
  if (!r || typeof r !== "object") return null;
  const details = compact({
    source_type: str(r.source_type, 20),
    source_url: cleanUrl(r.source_url),
    source_id: str(r.source_id, 60),
    headline: str(r.headline, 200),
    body: str(r.body, 300),
    media_type: str(r.media_type, 20),
    ctwa_clid: str(r.ctwa_clid, 300),
  });
  return Object.keys(details).length ? { type: "whatsapp_ad", details } : null;
}

// What the widget script sends: { page, landing, referrer }. The UTM parameters are read from the
// landing page address (the first page of the visit), else the current page.
export function webSource(input) {
  const i = input && typeof input === "object" ? input : {};
  const page = cleanUrl(i.page);
  const landing = cleanUrl(i.landing);
  let referrerHost;
  try {
    const ref = str(i.referrer, 600);
    if (ref) referrerHost = new URL(ref).hostname.slice(0, 100);
  } catch { /* not a URL */ }
  const utm = Object.keys(utmOf(landing)).length ? utmOf(landing) : utmOf(page);
  const details = compact({ page, landing, referrer_host: referrerHost, utm: Object.keys(utm).length ? utm : undefined });
  return { type: "website", details: Object.keys(details).length ? details : null };
}

// "/start promo-1" on Telegram. Only the code is kept, and only if it is a plain code.
export function telegramSource(text) {
  const m = /^\/start(?:\s+(\S+))?/.exec(String(text || ""));
  const payload = m && m[1] && /^[A-Za-z0-9_-]{1,64}$/.test(m[1]) ? m[1] : null;
  return payload ? { type: "telegram_link", details: { payload } } : null;
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Save the source of the message just received. Writes at most twice and usually not at all:
//  - the customer's first_* only while they are empty (never overwritten),
//  - the chat's source while it has none, or when it was "direct" and a real source shows up.
// A missing column (the E4 SQL not run yet) means the row has no such key, and nothing is tried.
// Never throws: a source note must not lose a message.
export async function recordSource(env, businessId, { customer, conversation, channel, source }) {
  try {
    const eff = source && SOURCE_TYPES.includes(source.type) ? source : DIRECT;
    const details = eff.details && Object.keys(eff.details).length ? eff.details : null;

    if (customer && has(customer, "first_channel") && !customer.first_channel) {
      await query(
        env,
        "update customers set first_channel = coalesce(first_channel, $1), first_source = coalesce(first_source, $2), " +
          "first_source_details = coalesce(first_source_details, $3::jsonb) where id = $4 and business_id = $5",
        [channel, eff.type, details ? JSON.stringify(details) : null, customer.id, businessId]
      );
    }
    if (conversation && has(conversation, "source")) {
      const cur = conversation.source;
      if (!cur || (cur.type === "direct" && eff.type !== "direct")) {
        await query(env, "update conversations set source = $1::jsonb where id = $2 and business_id = $3", [
          JSON.stringify({ type: eff.type, channel, details }),
          conversation.id,
          businessId,
        ]);
      }
    }
  } catch (err) {
    console.error("record source failed:", err instanceof Error ? err.message : String(err));
  }
}
