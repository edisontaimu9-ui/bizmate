import { runAutomations } from "./automations.js";
import { hubspotFromEvent } from "./hubspot.js";
import { query } from "./db.js";
import { HttpError } from "./http.js";
import { encryptSecret, decryptSecret } from "./credentials.js";
import { apiAllowed } from "./apiKeys.js";
import { pushToBusiness } from "./webpush.js";

// I3: outgoing webhooks. An event is written once (emitEvent) as one pending delivery per endpoint that wants
// it. The 5 minute tick sends them (runWebhookDeliveries), so a delivery arrives within about 5 minutes of the
// event, not at once. Body is JSON { id, type, created_at, data }, signed with HMAC-SHA256 over "<t>.<body>".
export const EVENTS = ["customer.created", "customer.updated", "message.received", "handoff.requested", "lead.captured", "order.created", "order.status_changed", "order.paid"];
const MAX_ENDPOINTS = 5;
const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [5, 30, 120, 720]; // after attempt 1, 2, 3, 4: five tries over about 14 hours
const DISABLE_AT = 20; // failed attempts in a row
const PENDING_CAP = 500; // per endpoint, so a dead endpoint cannot grow the table without end
const TIMEOUT_MS = 10000;
const TICK_BATCH = 5;
const BAD_SUFFIX = [".local", ".internal", ".localhost", ".lan", ".home", ".corp", ".intranet", ".home.arpa", "trybizmate.online"];

const secretContext = (businessId, endpointId) => `${businessId}:webhook:${endpointId}`;
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const msg = (e) => (e instanceof Error ? e.message : String(e));

// ---------- url rule (https, a real host name, no addresses, no BizMate itself) ----------
export function checkWebhookUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? "").trim()); } catch { throw new HttpError("The address is not a valid URL", 422); }
  if (String(raw).length > 500) throw new HttpError("The address is too long (500 characters at most)", 422);
  if (u.protocol !== "https:") throw new HttpError("The address must start with https://", 422);
  if (u.username || u.password) throw new HttpError("The address cannot contain a user name or password", 422);
  if (u.port && u.port !== "443") throw new HttpError("Only the standard https port is allowed", 422);
  const h = u.hostname.toLowerCase();
  const labels = h.split(".");
  if (!/^[a-z0-9.-]+$/.test(h) || labels.length < 2 || labels.some((l) => !l) || /^\d+$/.test(labels[labels.length - 1])) throw new HttpError("Use a public host name, not an IP address", 422);
  if (BAD_SUFFIX.some((s) => h === s.replace(/^\./, "") || h.endsWith(s))) throw new HttpError("That host name is not allowed", 422);
  u.hash = "";
  return u.toString();
}

export function cleanEvents(v) {
  const list = v === undefined ? EVENTS : v;
  if (!Array.isArray(list) || !list.length) throw new HttpError("Choose at least one event", 422);
  const bad = list.filter((e) => !EVENTS.includes(e));
  if (bad.length) throw new HttpError(`Unknown event: ${String(bad[0]).slice(0, 40)}`, 422);
  return [...new Set(list)];
}

const view = (r) => ({ id: r.id, url: r.url, description: r.description || "", events: r.events, enabled: r.enabled, failures: r.failures, disabled_reason: r.disabled_reason || null, created_at: r.created_at });

// ---------- owner side ----------
export async function listEndpoints(env, businessId) {
  const rows = await query(env, "select * from webhook_endpoints where business_id = $1::uuid order by created_at", [businessId]);
  return rows.map(view);
}

export async function createEndpoint(env, businessId, uid, { url, events, description }) {
  if (!(await apiAllowed(env, businessId))) throw new HttpError("Your plan does not include webhooks. Open Plan and billing to choose a bigger plan.", 409);
  const clean = checkWebhookUrl(url);
  const ev = cleanEvents(events);
  const desc = String(description ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const [{ c }] = await query(env, "select count(*)::int as c from webhook_endpoints where business_id = $1::uuid", [businessId]);
  if (c >= MAX_ENDPOINTS) throw new HttpError(`You can have ${MAX_ENDPOINTS} webhook addresses. Remove one first.`, 409);
  const id = crypto.randomUUID();
  const secret = "whsec_" + hex(crypto.getRandomValues(new Uint8Array(24)));
  const enc = await encryptSecret(env, secret, secretContext(businessId, id));
  const [row] = await query(env, "insert into webhook_endpoints (id, business_id, url, description, secret_enc, events, created_by) values ($1::uuid, $2::uuid, $3, $4, $5, $6::text[], $7) returning *", [id, businessId, clean, desc, enc, ev, uid]);
  return { ...view(row), secret }; // the only time the secret is returned
}

export async function updateEndpoint(env, businessId, id, body) {
  const sets = [], args = [id, businessId];
  if ("events" in body) { args.push(cleanEvents(body.events)); sets.push(`events = $${args.length}::text[]`); }
  if ("description" in body) { args.push(String(body.description ?? "").replace(/\s+/g, " ").trim().slice(0, 80)); sets.push(`description = $${args.length}`); }
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") throw new HttpError("enabled must be true or false", 422);
    sets.push(body.enabled ? "enabled = true, failures = 0, disabled_reason = null" : "enabled = false, disabled_reason = 'Switched off by the owner'");
  }
  if (!sets.length) throw new HttpError("Nothing to change", 422);
  const rows = await query(env, `update webhook_endpoints set ${sets.join(", ")} where id = $1::uuid and business_id = $2::uuid returning *`, args);
  if (!rows[0]) throw new HttpError("Webhook address not found", 404);
  return view(rows[0]);
}

export async function deleteEndpoint(env, businessId, id) {
  const rows = await query(env, "delete from webhook_endpoints where id = $1::uuid and business_id = $2::uuid returning id", [id, businessId]);
  if (!rows[0]) throw new HttpError("Webhook address not found", 404);
}

export async function listDeliveries(env, businessId, endpointId) {
  const [ep] = await query(env, "select id from webhook_endpoints where id = $1::uuid and business_id = $2::uuid", [endpointId, businessId]);
  if (!ep) throw new HttpError("Webhook address not found", 404);
  return query(env, "select id, event_id, event_type, status, attempts, last_status, last_error, created_at, delivered_at from webhook_deliveries where endpoint_id = $1::uuid order by created_at desc limit 25", [endpointId]);
}

// ---------- sending ----------
async function sign(secret, t, body) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`))));
}

// I7: a Google Apps Script web app runs the script and then answers a POST with a 302 to
// script.googleusercontent.com. That one hand-off counts as delivered, and only for an address on
// script.google.com whose Location points at Google. It is never followed. Every other 3xx fails.
export function isAppsScriptHandoff(addressUrl, status, location) {
  if (![301, 302, 303, 307].includes(status)) return false;
  try {
    if (new URL(addressUrl).hostname !== "script.google.com") return false;
    const to = new URL(String(location || ""));
    return to.protocol === "https:" && (to.hostname === "script.googleusercontent.com" || to.hostname === "script.google.com");
  } catch { return false; }
}

// One attempt. Never throws. Redirects are not followed (a 3xx counts as a failure, except the Apps Script hand-off above), 10 second limit, the answer body is never read.
export async function attempt(env, ep, deliveryId, payload) {
  try {
    const secret = await decryptSecret(env, ep.secret_enc, secretContext(ep.business_id, ep.id));
    const body = JSON.stringify(payload);
    const t = Math.floor(Date.now() / 1000);
    const res = await fetch(checkWebhookUrl(ep.url), {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json", "User-Agent": "BizMate-Webhooks/1", "BizMate-Event": payload.type, "BizMate-Delivery": deliveryId,
        "BizMate-Signature": `t=${t},v1=${await sign(secret, t, body)}`,
      },
      body,
    });
    try { await res.body?.cancel(); } catch { /* nothing to free */ }
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, error: null };
    if (isAppsScriptHandoff(ep.url, res.status, res.headers.get("Location"))) return { ok: true, status: res.status, error: null };
    return { ok: false, status: res.status, error: res.status >= 300 && res.status < 400 ? `Redirect (${res.status}) not followed` : `Answered ${res.status}` };
  } catch (err) {
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    if (!timeout) console.error("webhook attempt failed", msg(err));
    return { ok: false, status: null, error: timeout ? "No answer within 10 seconds" : "Could not connect" };
  }
}

// Owner presses Send test: one signed webhook.test, sent now, kept in the log, never retried, never counted toward switching off.
export async function sendTest(env, businessId, id) {
  const [ep] = await query(env, "select * from webhook_endpoints where id = $1::uuid and business_id = $2::uuid", [id, businessId]);
  if (!ep) throw new HttpError("Webhook address not found", 404);
  const deliveryId = crypto.randomUUID(), eventId = crypto.randomUUID();
  const payload = { id: eventId, type: "webhook.test", created_at: new Date().toISOString(), data: { message: "This is a test from BizMate." } };
  const r = await attempt(env, ep, deliveryId, payload);
  await query(env, "insert into webhook_deliveries (id, business_id, endpoint_id, event_id, event_type, payload, status, attempts, last_status, last_error, delivered_at) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'webhook.test', $5::jsonb, $6, 1, $7::int, $8, $9)",
    [deliveryId, businessId, id, eventId, payload, r.ok ? "delivered" : "failed", r.status, r.error, r.ok ? new Date().toISOString() : null]).catch((e) => console.error("test delivery not logged", msg(e)));
  return { ok: r.ok, status: r.status, error: r.error };
}

// ---------- events ----------
let offUntil = 0; // the tables are missing (SQL not run yet): do not try again for a minute

// Never throws. data is an object or an async function giving one (only run when someone is listening).
export async function emitEvent(env, businessId, type, data) {
  await runAutomations(env, businessId, type, data); // I9a, never throws
  await hubspotFromEvent(env, businessId, type, data); // I10d, never throws
  try {
    if (Date.now() < offUntil || !businessId) return;
    const [one] = await query(env, "select 1 as x from webhook_endpoints where business_id = $1::uuid and enabled and $2::text = any(events) limit 1", [businessId, type]);
    if (!one) return;
    const body = typeof data === "function" ? await data() : data;
    const eventId = crypto.randomUUID();
    const payload = { id: eventId, type, created_at: new Date().toISOString(), data: body };
    await query(env,
      "insert into webhook_deliveries (business_id, endpoint_id, event_id, event_type, payload) " +
      "select e.business_id, e.id, $3::uuid, $2::text, $4::jsonb from webhook_endpoints e where e.business_id = $1::uuid and e.enabled and $2::text = any(e.events) " +
      "and exists (select 1 from subscriptions s join subscription_plans p on p.id = s.plan_id where s.business_id = e.business_id and p.features->>'api' = 'true') " +
      `and (select count(*) from webhook_deliveries d where d.endpoint_id = e.id and d.status = 'pending') < ${PENDING_CAP}`,
      [businessId, type, eventId, payload]);
  } catch (err) {
    const m = msg(err);
    if (/does not exist/.test(m)) offUntil = Date.now() + 60000;
    console.error("webhook event not queued", type, m);
  }
}

// I9d: a rule's "call webhook" action. One address, sent by the tick like any other delivery.
export async function queueForEndpoint(env, businessId, endpointId, type, data) {
  const [ep] = await query(env, "select id, enabled from webhook_endpoints where id = $1::uuid and business_id = $2::uuid", [endpointId, businessId]);
  if (!ep) return "Skipped: webhook address was removed";
  if (!ep.enabled) return "Skipped: webhook address is switched off";
  if (!(await apiAllowed(env, businessId))) return "Skipped: your plan does not include webhooks";
  const eventId = crypto.randomUUID();
  const payload = { id: eventId, type, created_at: new Date().toISOString(), data };
  const rows = await query(env,
    "insert into webhook_deliveries (business_id, endpoint_id, event_id, event_type, payload) select $1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb " +
    `where (select count(*) from webhook_deliveries where endpoint_id = $2::uuid and status = 'pending') < ${PENDING_CAP} returning id`,
    [businessId, endpointId, eventId, type, payload]);
  return rows.length ? "Done" : "Skipped: too many deliveries are waiting";
}

// ---------- the tick ----------
export async function runWebhookDeliveries(env, limit = TICK_BATCH) {
  try {
    if (Date.now() < offUntil) return 0;
    // Claim with a 10 minute lease, so a worker that dies mid send is retried later instead of being stuck.
    const rows = await query(env,
      "update webhook_deliveries set next_attempt_at = now() + interval '10 minutes' where id in (select id from webhook_deliveries where status = 'pending' and next_attempt_at <= now() order by next_attempt_at limit " + Math.max(1, Math.min(10, limit | 0)) + " for update skip locked) returning *", []);
    if (!rows.length) return 0;
    const eps = new Map((await query(env, "select * from webhook_endpoints where id = any($1::uuid[])", [[...new Set(rows.map((r) => r.endpoint_id))]])).map((e) => [e.id, e]));
    for (const d of rows) {
      const ep = eps.get(d.endpoint_id);
      if (!ep || !ep.enabled) {
        await query(env, "update webhook_deliveries set status = 'failed', last_error = 'Address is switched off or removed' where id = $1::uuid", [d.id]).catch(() => {});
        continue;
      }
      const r = await attempt(env, ep, d.id, d.payload);
      await recordResult(env, d, ep, r);
    }
    if (Math.random() < 0.05) await query(env, "delete from webhook_deliveries where created_at < now() - interval '7 days'", []).catch(() => {});
    return rows.length;
  } catch (err) {
    const m = msg(err);
    if (/does not exist/.test(m)) offUntil = Date.now() + 60000;
    console.error("webhook deliveries failed", m);
    return 0;
  }
}

async function recordResult(env, d, ep, r) {
  try {
    const n = Number(d.attempts) + 1;
    if (r.ok) {
      await query(env, "update webhook_deliveries set status = 'delivered', attempts = $2::int, last_status = $3::int, last_error = null, delivered_at = now() where id = $1::uuid", [d.id, n, r.status]);
      if (ep.failures > 0) await query(env, "update webhook_endpoints set failures = 0 where id = $1::uuid", [ep.id]);
      return;
    }
    const last = n >= MAX_ATTEMPTS;
    await query(env, "update webhook_deliveries set status = $2, attempts = $3::int, last_status = $4::int, last_error = $5, next_attempt_at = now() + ($6::int * interval '1 minute') where id = $1::uuid",
      [d.id, last ? "failed" : "pending", n, r.status, r.error, RETRY_MINUTES[Math.min(n - 1, RETRY_MINUTES.length - 1)]]);
    const [e] = await query(env, `update webhook_endpoints set failures = failures + 1, enabled = case when failures + 1 >= ${DISABLE_AT} then false else enabled end, disabled_reason = case when failures + 1 >= ${DISABLE_AT} then 'Switched off after ${DISABLE_AT} failed deliveries in a row' else disabled_reason end where id = $1::uuid returning enabled, failures`, [ep.id]);
    if (e && !e.enabled && Number(e.failures) === DISABLE_AT) {
      await pushToBusiness(env, ep.business_id, { body: "A webhook address was switched off after 20 failed deliveries. Check it in Settings, Developer.", url: "/pages/settings.html", tag: "webhook-off" }).catch(() => {});
    }
  } catch (err) {
    console.error("webhook result not recorded", msg(err));
  }
}

// ---------- payload shapes (ids and the fields an integration needs, never tokens or card data) ----------
export const orderData = (o) => ({
  id: o.id, order_no: o.order_no, status: o.status, payment_status: o.payment_status, payment_method: o.payment_method || "",
  total: o.total === undefined || o.total === null ? null : Number(o.total), currency: o.currency, customer_id: o.customer_id || null,
  customer_name: o.customer_name || "", customer_phone: o.customer_phone || "", channel: o.channel, source: o.source, created_at: o.created_at,
});
export const customerData = (c, source) => ({ id: c.id, phone: c.whatsapp_number || null, name: c.name || null, source });
// I10: customer.updated carries the fields a CRM or sheet keeps in step.
export const customerUpdatedData = (c, source) => ({ ...customerData(c, source), tags: c.tags || [], custom_fields: c.custom_fields || {}, opt_in_status: c.opt_in_status || "unknown" });
