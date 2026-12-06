// E4: how to show where a customer or a chat came from. Plain text only; callers escape it.

export const CHANNEL_NAMES = { whatsapp: "WhatsApp", web: "Website chat", telegram: "Telegram" };
export const SOURCE_NAMES = { whatsapp_ad: "WhatsApp ad", website: "Website", telegram_link: "Telegram link", direct: "Direct" };

function path(url) {
  try {
    const u = new URL(url);
    return (u.hostname + (u.pathname === "/" ? "" : u.pathname)).slice(0, 60);
  } catch {
    return "";
  }
}

// The specific part: the ad headline, the landing page and campaign, the start code.
export function sourceDetail(type, d) {
  if (!d || typeof d !== "object") return "";
  if (type === "whatsapp_ad") return d.headline ? `"${d.headline}"` : d.source_url ? path(d.source_url) : "";
  if (type === "telegram_link") return d.payload ? `code ${d.payload}` : "";
  if (type === "website") {
    const bits = [];
    const where = d.landing || d.page;
    if (where) bits.push(path(where));
    const u = d.utm || {};
    const camp = [u.source, u.medium, u.campaign].filter(Boolean).join(" / ");
    if (camp) bits.push(camp);
    else if (d.referrer_host) bits.push(`from ${d.referrer_host}`);
    return bits.filter(Boolean).join(" · ");
  }
  return "";
}

// "Website chat · Website · /pricing · google / cpc / spring". Empty when nothing is known.
export function sourceText(channel, type, details) {
  if (!channel && !type) return "";
  const parts = [CHANNEL_NAMES[channel] || channel || ""];
  if (type) parts.push(SOURCE_NAMES[type] || type);
  const d = sourceDetail(type, details);
  if (d) parts.push(d);
  return parts.filter(Boolean).join(" · ");
}

// A customer row's first channel, with a guess for rows from before E4.
export function firstChannelOf(c) {
  return c.first_channel || (c.whatsapp_number ? "whatsapp" : "");
}
