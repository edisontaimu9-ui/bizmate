import { HttpError } from "./http.js";

// G2: the small PayChangu HTTP helper. Shared by nothing else yet.
// G-A (tenants pay BizMate) uses BizMate's own key from the Worker secret
// PAYCHANGU_SECRET_KEY. G-B (G5, G6) will pass each tenant's own token to
// paychanguRequest and never this key.
//
// Rules: one host only, redirects never followed (the key would go with them),
// a short timeout, and the key, the request body and customer details are never logged.

export const PAYCHANGU_HOST = "https://api.paychangu.com";
const TIMEOUT_MS = 10000;

export function paychanguConfigured(env) {
  return typeof env?.PAYCHANGU_SECRET_KEY === "string" && env.PAYCHANGU_SECRET_KEY.length > 8;
}

export function paychanguTestMode(env) {
  return String(env?.PAYCHANGU_MODE || "").toLowerCase() === "test";
}

function clip(v, max) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

// path must start with "/". bearer is the secret key or a tenant token.
// opts.raw: hand back { ok, status, data } for an HTTP error answer instead of throwing (the caller decides).
// Network errors, timeouts and redirects always throw.
export async function paychanguRequest(bearer, method, path, body, opts = {}) {
  if (!bearer) throw new HttpError("Online payment is not set up yet", 503);
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) throw new Error("bad PayChangu path");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(PAYCHANGU_HOST + path, {
      method,
      redirect: "manual",
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    console.error("paychangu request failed", err && err.name === "AbortError" ? "timeout" : "network");
    throw new HttpError("PayChangu did not answer. Try again in a minute.", 502);
  } finally {
    clearTimeout(timer);
  }
  if (res.status >= 300 && res.status < 400) {
    console.error("paychangu redirected", res.status);
    throw new HttpError("PayChangu did not answer as expected. Try again later.", 502);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (opts.raw) return { ok: false, status: res.status, data };
    console.error("paychangu error", res.status, clip(typeof data.message === "string" ? data.message : "", 120));
    throw new HttpError("PayChangu could not start the payment. Try again later.", 502);
  }
  return opts.raw ? { ok: true, status: res.status, data } : data;
}

// Standard Checkout. The amount, currency and tx_ref come from our own database.
// Returns the checkout_url (https, a paychangu.com host) or throws.
export async function createCheckout(env, p) {
  const data = await paychanguRequest(env.PAYCHANGU_SECRET_KEY, "POST", "/payment", {
    amount: String(p.amount),
    currency: p.currency,
    tx_ref: p.tx_ref,
    email: p.email,
    first_name: clip(p.first_name, 40),
    last_name: clip(p.last_name, 40),
    callback_url: p.callback_url,
    return_url: p.return_url,
    customization: { title: clip(p.title, 60), description: clip(p.description, 120) },
    meta: p.meta || {},
  });
  const url = data && data.data && data.data.checkout_url;
  let u = null;
  try { u = new URL(String(url)); } catch { u = null; }
  if (!u || u.protocol !== "https:" || !(u.hostname === "paychangu.com" || u.hostname.endsWith(".paychangu.com"))) {
    console.error("paychangu checkout answer had no usable checkout_url");
    throw new HttpError("PayChangu could not start the payment. Try again later.", 502);
  }
  return u.toString();
}

const TX_REF_RE = /^[A-Za-z0-9_-]{6,80}$/;

// "15,000.00", "15000" and 15000 all become 15000. Anything else becomes null.
export function toAmount(v) {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

// G3: ask PayChangu what really happened to a transaction (documented verify-payment, BizMate's own key).
// Never trusts a redirect or a webhook body. Returns one of:
//   { state: "not_found" }   PayChangu has no such transaction (yet)
//   { state: "paid" | "failed" | "pending", tx_ref, currency, amount, reference, mode }
// Throws HttpError(502) when PayChangu cannot be reached or answers with an error, so callers can retry later.
export async function verifyPayment(env, txRef) {
  if (!TX_REF_RE.test(String(txRef || ""))) return { state: "not_found" };
  const r = await paychanguRequest(env.PAYCHANGU_SECRET_KEY, "GET", `/verify-payment/${encodeURIComponent(txRef)}`, undefined, { raw: true });
  if (!r.ok) {
    if (r.status === 404) return { state: "not_found" };
    console.error("paychangu verify error", r.status);
    throw new HttpError("PayChangu could not confirm the payment. Try again later.", 502);
  }
  const d = r.data && r.data.data;
  if (!d || typeof d !== "object") return { state: "not_found" };
  const st = String(d.status || "").toLowerCase();
  const state = st === "success" ? "paid" : st === "failed" || st === "cancelled" || st === "canceled" ? "failed" : "pending";
  return {
    state,
    tx_ref: String(d.tx_ref || ""),
    currency: String(d.currency || "").toUpperCase(),
    amount: toAmount(d.amount),
    reference: clip(d.reference, 64),
    mode: String(d.mode || "").toLowerCase(),
  };
}

// G3: the webhook "Signature" header is the hex HMAC-SHA256 of the RAW body with the webhook secret.
// Compared in constant time.
export async function verifyWebhookSignature(secret, rawBody, header) {
  if (!secret || typeof header !== "string" || !header.trim()) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(rawBody)));
  const want = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  const got = header.trim().toLowerCase();
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
