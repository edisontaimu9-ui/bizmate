import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { encryptSecret, decryptSecret } from "./credentials.js";
import { PAYCHANGU_HOST, paychanguRequest, toAmount } from "./paychangu.js";

// G5: a tenant connects their OWN PayChangu account. BizMate's own key is never used here.
// Found with the G5a probe (test mode): authorize-link needs no key, the answer is { url },
// state comes back, and the token arrives in the redirect URL QUERY. The token is stored
// encrypted and never returned or logged.

const STATE_MINUTES = 10;
const tokenCtx = (businessId) => `${businessId}:paychangu_token`;
const whCtx = (businessId) => `${businessId}:paychangu_wh_secret`;

export const connectMode = (env) => (String(env.PAYCHANGU_CONNECT_MODE || "").toLowerCase() === "live" ? "live" : "test");
export const connectAvailable = (env) => !!(env.PAYCHANGU_CONNECT_CLIENT_ID && env.CREDENTIALS_ENCRYPTION_KEY);

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

async function authorizeLink(params) {
  let res;
  try {
    res = await fetch(`${PAYCHANGU_HOST}/connect/authorize-link?${new URLSearchParams(params)}`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(10000), headers: { Accept: "application/json" },
    });
  } catch {
    throw new HttpError("PayChangu did not answer. Try again in a minute.", 502);
  }
  const data = await res.json().catch(() => ({}));
  let u = null;
  try { u = new URL(String(data.url)); } catch {}
  if (!res.ok || !u || u.protocol !== "https:" || !(u.hostname === "paychangu.com" || u.hostname.endsWith(".paychangu.com"))) {
    console.error("paychangu connect link failed", res.status);
    throw new HttpError("PayChangu could not start the connection. Try again later.", 502);
  }
  return u.toString();
}

export async function startConnect(env, { businessId, uid, apiOrigin }) {
  if (!connectAvailable(env)) throw new HttpError("Connecting PayChangu is not set up yet", 503);
  await query(env, "delete from payment_connect_states where created_at < now() - interval '1 hour'");
  const [{ n }] = await query(env, "select count(*)::int as n from payment_connect_states where business_id = $1", [businessId]);
  if (Number(n) >= 10) throw new HttpError("Too many tries. Wait an hour and try again.", 429);
  const state = randomHex(24);
  const whKey = randomHex(16);
  const whSecret = randomHex(24);
  const mode = connectMode(env);
  await query(
    env,
    `insert into payment_connect_states (state_hash, business_id, uid, wh_key, wh_secret_enc, mode, expires_at)
     values ($1, $2, $3, $4, $5, $6, now() + interval '${STATE_MINUTES} minutes')`,
    [await sha256(state), businessId, uid, whKey, await encryptSecret(env, whSecret, whCtx(businessId)), mode]
  );
  return authorizeLink({
    client_id: env.PAYCHANGU_CONNECT_CLIENT_ID,
    redirect_uri: `${apiOrigin}/connect/paychangu/callback`,
    scope: "payments:write payments:read",
    mode,
    state,
    wh_url: `${apiOrigin}/webhooks/paychangu/connect/${whKey}`,
    wh_secret: whSecret,
  });
}

// Callback: keep the token as PENDING until the person confirms which business it is for.
// Returns the one time confirm code, or null.
export async function holdToken(env, params) {
  const state = params.get("state") || "";
  const token = params.get("access_token") || "";
  if (!state || !/^[\x21-\x7e]{16,512}$/.test(token)) return null;
  const stateHash = await sha256(state);
  const row = await selectOne(env, "payment_connect_states", { state_hash: stateHash });
  if (!row || row.used_at) return null;
  if (String(params.get("live_mode")) !== String(row.mode === "live")) return null;
  const seconds = Number(params.get("expires_in"));
  const expires = seconds > 0 && seconds < 315360000 ? new Date(Date.now() + seconds * 1000).toISOString() : null;
  const code = randomHex(24);
  const done = await query(
    env,
    `update payment_connect_states set used_at = now(), confirm_hash = $2, access_token_enc = $3, business_ref = $4, token_expires_at = $5
     where state_hash = $1 and used_at is null and expires_at > now() returning state_hash`,
    [stateHash, await sha256(code), await encryptSecret(env, token, tokenCtx(row.business_id)), String(params.get("business_ref") || "").slice(0, 40), expires]
  );
  return done.length ? code : null;
}

export async function pendingConnect(env, code) {
  if (!code) return null;
  const rows = await query(
    env,
    `select s.business_ref, s.mode, b.name from payment_connect_states s join businesses b on b.id = s.business_id
     where s.confirm_hash = $1 and s.access_token_enc is not null and s.expires_at > now()`,
    [await sha256(code)]
  );
  return rows[0] || null;
}

// One statement: take the pending token and save it, so a double tap saves once.
export async function confirmConnect(env, code) {
  if (!code) return false;
  const rows = await query(
    env,
    `with s as (delete from payment_connect_states where confirm_hash = $1 and access_token_enc is not null and expires_at > now() returning *)
     insert into payment_accounts (business_id, access_token_enc, wh_key, wh_secret_enc, mode, business_ref, expires_at)
     select business_id, access_token_enc, wh_key, wh_secret_enc, mode, business_ref, token_expires_at from s
     on conflict (business_id, provider) do update set access_token_enc = excluded.access_token_enc, wh_key = excluded.wh_key,
       wh_secret_enc = excluded.wh_secret_enc, mode = excluded.mode, business_ref = excluded.business_ref,
       expires_at = excluded.expires_at, status = 'connected', connected_at = now(), updated_at = now()
     returning business_id`,
    [await sha256(code)]
  );
  return rows.length > 0;
}

export async function cancelConnect(env, code) {
  if (code) await query(env, "delete from payment_connect_states where confirm_hash = $1", [await sha256(code)]);
}

export async function connectStatus(env, businessId) {
  const a = await selectOne(env, "payment_accounts", { business_id: businessId });
  const expired = a && a.expires_at && new Date(a.expires_at).getTime() < Date.now();
  return {
    available: connectAvailable(env),
    test_mode: connectMode(env) === "test",
    account: a ? { status: expired ? "expired" : a.status, mode: a.mode, business_ref: a.business_ref, connected_at: a.connected_at, expires_at: a.expires_at } : null,
  };
}

// Asks PayChangu whether the stored token still works (GET /connect/user, header only).
export async function checkConnect(env, businessId) {
  const a = await selectOne(env, "payment_accounts", { business_id: businessId });
  if (!a) return "none";
  const token = await decryptSecret(env, a.access_token_enc, tokenCtx(businessId));
  const r = await paychanguRequest(token, "GET", "/connect/user", undefined, { raw: true });
  const result = r.ok ? "ok" : r.status === 401 || r.status === 403 ? "refused" : "unknown";
  if (result !== "unknown") {
    await query(env, "update payment_accounts set status = $2, updated_at = now() where business_id = $1", [businessId, result === "ok" ? "connected" : "revoked"]);
  }
  return result;
}

export async function disconnect(env, businessId) {
  await query(env, "delete from payment_accounts where business_id = $1", [businessId]);
  await query(env, "delete from payment_connect_states where business_id = $1", [businessId]);
}

// G6a: TEMPORARY owner test. Can a tenant token create a payment and verify it? Test mode only,
// nothing is stored. Uses the tenant's token only, never BizMate's key.
const TEST_REF_RE = /^bz-test-[0-9a-f]{24}$/;

async function testToken(env, businessId) {
  if (connectMode(env) !== "test") throw new HttpError("Test payments work in test mode only", 409);
  const a = await selectOne(env, "payment_accounts", { business_id: businessId });
  if (!a || a.status !== "connected" || a.mode !== "test") throw new HttpError("Connect PayChangu first", 409);
  return decryptSecret(env, a.access_token_enc, tokenCtx(businessId));
}

const why = (r) => `${r.status} ${typeof r.data?.message === "string" ? r.data.message.slice(0, 120) : ""}`.trim();

export async function startTestPayment(env, { businessId, email, returnUrl }) {
  if (!email) throw new HttpError("Your account has no email address", 422);
  const token = await testToken(env, businessId);
  const txRef = `bz-test-${randomHex(12)}`;
  const r = await paychanguRequest(token, "POST", "/payment", {
    amount: "100", currency: "MWK", tx_ref: txRef, email, first_name: "BizMate", last_name: "Test",
    callback_url: returnUrl, return_url: returnUrl,
    customization: { title: "BizMate test", description: "Connected account test payment" },
  }, { raw: true });
  if (!r.ok) throw new HttpError(`PayChangu refused the payment: ${why(r)}`, 502);
  let u = null;
  try { u = new URL(String(r.data?.data?.checkout_url)); } catch {}
  if (!u || u.protocol !== "https:" || !(u.hostname === "paychangu.com" || u.hostname.endsWith(".paychangu.com"))) {
    throw new HttpError("PayChangu gave no payment page", 502);
  }
  return { tx_ref: txRef, url: u.toString() };
}

export async function verifyTestPayment(env, businessId, txRef) {
  if (!TEST_REF_RE.test(String(txRef || ""))) throw new HttpError("No test payment to check", 400);
  const token = await testToken(env, businessId);
  const r = await paychanguRequest(token, "GET", `/verify-payment/${txRef}`, undefined, { raw: true });
  if (!r.ok) return { message: `PayChangu could not verify it: ${why(r)}` };
  const d = r.data?.data || {};
  const matches = d.tx_ref === txRef && String(d.currency).toUpperCase() === "MWK" && toAmount(d.amount) >= 100;
  const status = String(d.status || "unknown").slice(0, 20);
  return { message: `Verified with your token: status ${status}, ${matches ? "amount and reference match" : "amount or reference do NOT match"}.` };
}
