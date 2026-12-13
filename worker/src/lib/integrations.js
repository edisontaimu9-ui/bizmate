import { query } from "./db.js";
import { shopifyStatus } from "./shopify.js";
import { wooStatus } from "./woocommerce.js";
import { connectStatus } from "./paychanguConnect.js";
import { apiAllowed, listKeys } from "./apiKeys.js";
import { listEndpoints } from "./webhooks.js";
import { listHooks } from "./inboundHooks.js";
import { hubspotStatus } from "./hubspot.js";

// I6: one read-only overview of every integration. It reuses the status code each existing card
// already trusts, so nothing here can disagree with those cards. No tokens, keys, secrets or
// addresses are returned, only states, counts and dates. One failing probe never breaks the page.

const latest = (list) => list.reduce((m, v) => (v && (!m || new Date(v) > new Date(m)) ? v : m), null);

async function safe(card, fn) {
  try {
    return { ...card, ...(await fn()) };
  } catch (err) {
    console.error("integration probe failed", card.key, err instanceof Error ? err.message : String(err));
    return { ...card, state: "unknown", summary: "Could not check right now", last_at: null };
  }
}

async function whatsapp(env, businessId) {
  let n = 0;
  try {
    const r = await query(env, "select count(*)::int as n from whatsapp_numbers where business_id = $1 and status = 'connected'", [businessId]);
    n = r[0].n;
  } catch { /* table may not exist yet */ }
  if (!n) {
    try {
      const r = await query(env, "select count(*)::int as n from whatsapp_accounts where business_id = $1 and status = 'connected'", [businessId]);
      n = r[0].n;
    } catch { /* no accounts table */ }
  }
  return n ? { state: "connected", summary: n === 1 ? "1 number connected" : `${n} numbers connected` } : { state: "off", summary: "Not connected" };
}

async function widget(env, businessId) {
  const r = await query(env, "select enabled from widget_settings where business_id = $1", [businessId]);
  return r[0] && r[0].enabled ? { state: "connected", summary: "Chat box is on" } : { state: "off", summary: "Chat box is off" };
}

async function telegram(env, businessId) {
  const r = await query(env, "select username, connected_at from telegram_bots where business_id = $1", [businessId]);
  return r[0] ? { state: "connected", summary: r[0].username ? `Bot @${r[0].username}` : "Bot connected", last_at: r[0].connected_at } : { state: "off", summary: "Not connected" };
}

async function shopify(env, businessId) {
  const s = await shopifyStatus(env, businessId);
  if (!s.connected) return { state: "off", summary: "Not connected" };
  return { state: "connected", summary: s.shop_name || s.shop_domain || "Shop connected", last_at: s.last_import_at || null, last_label: "Last import" };
}

async function woo(env, businessId) {
  const s = await wooStatus(env, businessId);
  if (!s.connected) return { state: "off", summary: "Not connected" };
  return { state: "connected", summary: "Store connected", last_at: s.last_import_at || null, last_label: "Last import" };
}

async function paychangu(env, businessId) {
  const s = await connectStatus(env, businessId);
  const a = s.account;
  if (!a) return { state: "off", summary: s.available ? "Not connected" : "Not available yet" };
  if (a.status === "connected") return { state: "connected", summary: a.mode === "test" ? "Connected (test mode)" : "Connected", last_at: a.connected_at, last_label: "Connected" };
  return { state: "attention", summary: a.status === "expired" ? "Connection expired, connect again" : "Connection needs attention", last_at: a.connected_at, last_label: "Connected" };
}

async function catalogue(env, businessId) {
  const r = await query(env, "select catalog_id, last_synced_at, auto_sync, auto_sync_error from catalog_settings where business_id = $1", [businessId]);
  const c = r[0];
  if (!c || !c.catalog_id) return { state: "off", summary: "No catalogue set" };
  if (c.auto_sync_error) return { state: "attention", summary: "Automatic updates stopped, see the card", last_at: c.last_synced_at, last_label: "Last sync" };
  return { state: "connected", summary: c.auto_sync ? "Catalogue set, automatic updates on" : "Catalogue set", last_at: c.last_synced_at, last_label: "Last sync" };
}

async function keys(env, businessId, allowed) {
  if (!allowed) return { state: "locked", summary: "Not in your plan" };
  const list = await listKeys(env, businessId);
  if (!list.length) return { state: "off", summary: "No keys yet" };
  return { state: "connected", summary: list.length === 1 ? "1 active key" : `${list.length} active keys`, last_at: latest(list.map((k) => k.last_used_at)), last_label: "Last used" };
}

async function webhooks(env, businessId, allowed) {
  if (!allowed) return { state: "locked", summary: "Not in your plan" };
  const list = await listEndpoints(env, businessId);
  if (!list.length) return { state: "off", summary: "No addresses yet" };
  const on = list.filter((w) => w.enabled).length;
  const stopped = list.length - on;
  if (stopped) return { state: "attention", summary: `${stopped} of ${list.length} switched off${list.some((w) => w.disabled_reason) ? " after failures" : ""}` };
  return { state: "connected", summary: on === 1 ? "1 address on" : `${on} addresses on` };
}

async function hooks(env, businessId, allowed) {
  if (!allowed) return { state: "locked", summary: "Not in your plan" };
  const list = await listHooks(env, businessId);
  if (!list.length) return { state: "off", summary: "No hooks yet" };
  const today = list.reduce((s, h) => s + h.sent_today, 0);
  return { state: "connected", summary: `${list.length === 1 ? "1 hook" : `${list.length} hooks`}, ${today} sent today`, last_at: latest(list.map((h) => h.last_used_at)), last_label: "Last used" };
}

async function hubspot(env, businessId) {
  const s = await hubspotStatus(env, businessId);
  if (!s.connected) return { state: "off", summary: "Not connected" };
  if (s.last_error) return { state: "attention", summary: "Last sync failed, see the card", last_at: s.last_sync_at, last_label: "Last sync" };
  return { state: "connected", summary: s.pending ? `Connected, ${s.pending} waiting` : "Connected", last_at: s.last_sync_at, last_label: "Last sync" };
}

// role: owner or manager. Developer cards are owner only, like their routes.
export async function integrationsOverview(env, businessId, role) {
  const owner = role === "owner";
  const allowed = owner ? await apiAllowed(env, businessId) : false;
  const cards = [
    safe({ key: "whatsapp", group: "Channels", title: "WhatsApp", href: "whatsapp.html", link: "Manage" }, () => whatsapp(env, businessId)),
    safe({ key: "web", group: "Channels", title: "Website chat box", href: "widget.html", link: "Manage" }, () => widget(env, businessId)),
    safe({ key: "telegram", group: "Channels", title: "Telegram", href: "channels.html", link: "Manage" }, () => telegram(env, businessId)),
    safe({ key: "shopify", group: "Store and payments", title: "Shopify", href: "products.html", link: "Manage" }, () => shopify(env, businessId)),
    safe({ key: "woocommerce", group: "Store and payments", title: "WooCommerce", href: "products.html", link: "Manage" }, () => woo(env, businessId)),
    safe({ key: "paychangu", group: "Store and payments", title: "PayChangu payments", href: "settings.html", link: "Manage" }, () => paychangu(env, businessId)),
    safe({ key: "catalogue", group: "Store and payments", title: "WhatsApp catalogue", href: "whatsapp.html", link: "Manage" }, () => catalogue(env, businessId)),
  ];
  if (owner) {
    cards.push(
      safe({ key: "hubspot", group: "CRM", title: "HubSpot", href: "settings.html", link: "Manage" }, () => hubspot(env, businessId)),
      safe({ key: "api_keys", group: "Developer", title: "API keys", href: "settings.html", link: "Manage" }, () => keys(env, businessId, allowed)),
      safe({ key: "webhooks", group: "Developer", title: "Outgoing webhooks", href: "settings.html", link: "Manage" }, () => webhooks(env, businessId, allowed)),
      safe({ key: "hooks", group: "Developer", title: "Inbound hooks", href: "settings.html", link: "Manage" }, () => hooks(env, businessId, allowed)),
    );
  }
  return { role, cards: await Promise.all(cards) };
}
