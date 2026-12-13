import { query } from "./db.js";
import { HttpError } from "./http.js";
import { encryptSecret, decryptSecret } from "./credentials.js";
import { assertFree, linkIds } from "./externalIds.js";

// I10d: HubSpot, one way (BizMate to HubSpot). The owner pastes a HubSpot Service Key (a legacy private app token also works; scopes
// crm.objects.contacts.read and crm.objects.contacts.write). It is stored AES-GCM encrypted, never returned.
// Rules: only https://api.hubapi.com, redirects refused, 10 s timeout. A HubSpot contact BizMate finds or
// creates is linked in customer_external_ids (system "hubspot"). HubSpot owns what it already holds: BizMate
// only fills blank name or phone fields and never overwrites them. Work is queued by events and sent from
// the 5 minute tick, a few per run (Workers Free subrequest limit).
const BASE = "https://api.hubapi.com";
const TOKEN_RE = /^[A-Za-z0-9._-]{20,300}$/;
const BACKOFF_MIN = [10, 30, 120, 360, 1440]; // 5 tries
const BATCH = 3;
let offUntil = 0;

const ctx = (businessId) => `${businessId}:hubspot_token`;
const msg = (e) => (e instanceof Error ? e.message : String(e));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

class HubspotError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function hs(token, method, path, body) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10000);
  try {
    const res = await fetch(BASE + path, {
      method, redirect: "manual", signal: ac.signal,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = (await res.text()).slice(0, 20000);
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (res.status >= 300 && res.status < 400) throw new HubspotError("HubSpot sent a redirect, refused", res.status);
    if (!res.ok) throw new HubspotError((data && data.message ? String(data.message) : `HubSpot answered ${res.status}`).slice(0, 200), res.status);
    return data;
  } catch (err) {
    if (err instanceof HubspotError) throw err;
    throw new HubspotError(err && err.name === "AbortError" ? "HubSpot did not answer in time" : "Could not reach HubSpot", 0);
  } finally { clearTimeout(timer); }
}

// ---------- connection (owner) ----------
export async function hubspotStatus(env, businessId) {
  const [c] = await query(env, "select connected_at, last_sync_at, last_error from hubspot_connections where business_id = $1::uuid", [businessId]);
  if (!c) return { connected: false };
  const [p] = await query(env, "select count(*)::int as n from hubspot_queue where business_id = $1::uuid and status = 'pending'", [businessId]);
  return { connected: true, connected_at: c.connected_at, last_sync_at: c.last_sync_at, last_error: c.last_error || null, pending: p ? p.n : 0 };
}

export async function connectHubspot(env, businessId, tokenInput) {
  const token = String(tokenInput || "").trim();
  if (!TOKEN_RE.test(token)) throw new HttpError("Paste your HubSpot Service Key", 422);
  try {
    await hs(token, "GET", "/crm/v3/objects/contacts?limit=1");
  } catch (err) {
    if (err.status === 401) throw new HttpError("HubSpot did not accept this token", 422);
    if (err.status === 403) throw new HttpError("The token works but lacks the scopes crm.objects.contacts.read and crm.objects.contacts.write", 422);
    throw new HttpError(`Could not check the token with HubSpot: ${err.message}`, 502);
  }
  const enc = await encryptSecret(env, token, ctx(businessId));
  await query(env,
    "insert into hubspot_connections (business_id, token_enc) values ($1::uuid, $2) on conflict (business_id) do update set token_enc = excluded.token_enc, connected_at = now(), last_error = null",
    [businessId, enc]);
  return hubspotStatus(env, businessId);
}

export async function disconnectHubspot(env, businessId) {
  await query(env, "delete from hubspot_queue where business_id = $1::uuid and status = 'pending'", [businessId]);
  await query(env, "delete from hubspot_connections where business_id = $1::uuid", [businessId]);
  return { connected: false };
}

// ---------- queueing, called from emitEvent (never throws) ----------
export async function hubspotFromEvent(env, businessId, type, data) {
  try {
    if (Date.now() < offUntil || !businessId) return;
    if (type !== "customer.created" && type !== "customer.updated" && type !== "order.paid") return;
    const [c] = await query(env, "select 1 as x from hubspot_connections where business_id = $1::uuid", [businessId]);
    if (!c) return;
    const body = typeof data === "function" ? await data() : data;
    if (!body || !body.id) return;
    if (type === "order.paid") {
      if (!body.customer_id) return;
      await query(env, "insert into hubspot_queue (business_id, kind, customer_id, order_id) values ($1::uuid, 'order_paid', $2::uuid, $3::uuid) on conflict do nothing", [businessId, body.customer_id, body.id]);
    } else {
      await query(env, "insert into hubspot_queue (business_id, kind, customer_id) values ($1::uuid, 'contact', $2::uuid) on conflict do nothing", [businessId, body.id]);
    }
  } catch (err) {
    if (/does not exist/.test(msg(err))) offUntil = Date.now() + 60000;
    console.error("hubspot not queued", type, msg(err));
  }
}

// ---------- the work ----------
const nameParts = (name) => {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  if (!n) return {};
  const i = n.indexOf(" ");
  return i < 0 ? { firstname: n } : { firstname: n.slice(0, i), lastname: n.slice(i + 1) };
};

// Returns the HubSpot contact id for a BizMate customer, creating or linking it. Fills blanks only.
async function ensureContact(env, token, businessId, customerId) {
  let [cu] = await query(env, "select id, name, whatsapp_number, merged_into from customers where id = $1::uuid and business_id = $2::uuid", [customerId, businessId]);
  if (cu && cu.merged_into) [cu] = await query(env, "select id, name, whatsapp_number, merged_into from customers where id = $1::uuid and business_id = $2::uuid", [cu.merged_into, businessId]);
  if (!cu) return { skip: "customer no longer exists" };
  if (!cu.whatsapp_number) return { skip: "customer has no phone number" };
  const phone = "+" + cu.whatsapp_number;
  const want = { phone, ...nameParts(cu.name) };

  const [link] = await query(env, "select external_id from customer_external_ids where business_id = $1::uuid and customer_id = $2::uuid and system = 'hubspot'", [businessId, cu.id]);
  let id = link ? link.external_id : null;
  let existing = null;
  if (id) {
    try { existing = await hs(token, "GET", `/crm/v3/objects/contacts/${encodeURIComponent(id)}?properties=firstname,lastname,phone`); }
    catch (err) { if (err.status === 404) id = null; else throw err; } // deleted in HubSpot: look again
  }
  if (!id) {
    const found = await hs(token, "POST", "/crm/v3/objects/contacts/search", { filterGroups: [{ filters: [{ propertyName: "phone", operator: "EQ", value: phone }] }], properties: ["firstname", "lastname", "phone"], limit: 1 });
    existing = found && found.results && found.results[0] ? found.results[0] : null;
    if (existing) id = String(existing.id);
  }
  if (!id) {
    const made = await hs(token, "POST", "/crm/v3/objects/contacts", { properties: want });
    id = String(made.id);
  } else {
    const have = (existing && existing.properties) || {};
    const fill = {};
    for (const [k, v] of Object.entries(want)) if (v && !have[k]) fill[k] = v; // blanks only
    if (Object.keys(fill).length) await hs(token, "PATCH", `/crm/v3/objects/contacts/${encodeURIComponent(id)}`, { properties: fill });
  }
  if (!link || link.external_id !== id) {
    const ids = { hubspot: id };
    try { await assertFree(env, businessId, ids, cu.id); } catch { throw new HubspotError("This HubSpot contact is already linked to another BizMate customer", 0); }
    await linkIds(env, businessId, cu.id, ids);
  }
  return { id };
}

async function doOrderNote(env, token, businessId, row) {
  const c = await ensureContact(env, token, businessId, row.customer_id);
  if (c.skip) return c.skip;
  const [o] = await query(env, "select order_no, total, currency, channel, payment_method from orders where id = $1::uuid and business_id = $2::uuid", [row.order_id, businessId]);
  if (!o) return "order no longer exists";
  const text = `BizMate order #${o.order_no} paid: ${o.currency} ${Number(o.total).toLocaleString("en-US")}${o.payment_method ? " by " + o.payment_method : ""} (${o.channel}).`;
  await hs(token, "POST", "/crm/v3/objects/notes", {
    properties: { hs_note_body: esc(text), hs_timestamp: new Date().toISOString() },
    associations: [{ to: { id: c.id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] }],
  });
  return null;
}

export async function runHubspotQueue(env, limit = BATCH) {
  try {
    if (Date.now() < offUntil) return 0;
    const rows = await query(env,
      "update hubspot_queue set next_attempt_at = now() + interval '10 minutes' where id in (select id from hubspot_queue where status = 'pending' and next_attempt_at <= now() order by id limit " + Number(limit) + " for update skip locked) returning *", []);
    if (!rows.length) return 0;
    const tokens = new Map();
    for (const r of rows) {
      try {
        if (!tokens.has(r.business_id)) {
          const [c] = await query(env, "select token_enc from hubspot_connections where business_id = $1::uuid", [r.business_id]);
          tokens.set(r.business_id, c ? await decryptSecret(env, c.token_enc, ctx(r.business_id)) : null);
        }
        const token = tokens.get(r.business_id);
        if (!token) { await query(env, "update hubspot_queue set status = 'failed', last_error = 'HubSpot is not connected' where id = $1", [r.id]); continue; }
        const note = r.kind === "order_paid" ? await doOrderNote(env, token, r.business_id, r) : (await ensureContact(env, token, r.business_id, r.customer_id)).skip || null;
        await query(env, "update hubspot_queue set status = 'done', last_error = $2 where id = $1", [r.id, note]);
        await query(env, "update hubspot_connections set last_sync_at = now(), last_error = null where business_id = $1::uuid", [r.business_id]);
      } catch (err) {
        const m = (err instanceof HubspotError ? err.message : "Could not sync this item").slice(0, 200);
        const bad = err instanceof HubspotError && (err.status === 401 || err.status === 403);
        const tries = r.attempts + 1;
        const give = bad || tries >= BACKOFF_MIN.length || (err instanceof HubspotError && err.status >= 400 && err.status < 500 && err.status !== 429);
        console.error("hubspot sync failed", r.id, err instanceof HubspotError ? `${err.status} ${err.message}` : msg(err));
        await query(env, give
          ? "update hubspot_queue set status = 'failed', attempts = $2, last_error = $3 where id = $1"
          : `update hubspot_queue set attempts = $2, last_error = $3, next_attempt_at = now() + interval '${BACKOFF_MIN[tries - 1]} minutes' where id = $1`, [r.id, tries, m]).catch(() => {});
        await query(env, "update hubspot_connections set last_error = $2 where business_id = $1::uuid", [r.business_id, bad ? "HubSpot refused the key. Connect again with a new key." : m]).catch(() => {});
      }
    }
    if (Math.random() < 0.05) await query(env, "delete from hubspot_queue where status <> 'pending' and created_at < now() - interval '14 days'", []).catch(() => {});
    return rows.length;
  } catch (err) {
    if (/does not exist/.test(msg(err))) offUntil = Date.now() + 60000;
    console.error("hubspot queue failed", msg(err));
    return 0;
  }
}
