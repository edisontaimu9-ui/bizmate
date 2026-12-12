import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { billingSummary, startCheckout, settlePayment, checkMyPayments } from "../lib/billing.js";
import { paychanguConfigured, verifyWebhookSignature } from "../lib/paychangu.js";

// G1: GET /api/billing   owner only. Current plan and status, the plans on offer, payment history.
export async function getBilling(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  try {
    return json(await billingSummary(env, businessId));
  } catch (err) {
    console.error("billing summary failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Billing is not set up yet", 503);
  }
}

// G2 helpers: where the Worker and the app live. Optional secrets or vars PUBLIC_API_URL and APP_URL
// override the defaults; APP_URL must be one of ALLOWED_ORIGINS.
export function apiOrigin(env) {
  const v = String(env.PUBLIC_API_URL || "").replace(/\/+$/, "");
  return /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(v) ? v : "https://api.trybizmate.online";
}
export function appOrigin(env) {
  const v = String(env.APP_URL || "").replace(/\/+$/, "");
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return v && allowed.includes(v) ? v : "https://trybizmate.online";
}

// G2: POST /api/billing/checkout { plan_id }   owner only.
// Returns { checkout_url }. The browser goes there. Nothing is activated.
export async function postCheckout(request, env) {
  const { uid, email } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const out = await startCheckout(env, {
    businessId,
    email,
    planId: body && body.plan_id,
    apiOrigin: apiOrigin(env),
    appOrigin: appOrigin(env),
  });
  return json({ checkout_url: out.checkout_url });
}

// G2: the two places PayChangu sends the customer's browser back to.
// They READ NOTHING from the request and change NOTHING: a redirect is not proof of payment
// (G3 verifies with PayChangu). They only send the person to the Billing page with a note to show.
function backToBilling(env, note) {
  return new Response(null, {
    status: 302,
    headers: { Location: `${appOrigin(env)}/pages/billing.html?back=${note}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
export async function billingCallback(request, env) {
  return request.method === "POST" ? json({ ok: true }) : backToBilling(env, "checking");
}
export async function billingReturn(request, env) {
  return request.method === "POST" ? json({ ok: true }) : backToBilling(env, "cancelled");
}

// G3: POST /api/billing/check   owner only. Asks PayChangu about this business's own open payments
// (the Check payment button, and the page right after PayChangu sends the customer back).
// Returns { results: [...], billing } where billing is the same summary as GET /api/billing.
export async function postCheckPayments(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid, { roles: OWNER });
  const results = await checkMyPayments(env, businessId);
  return json({ results, billing: await billingSummary(env, businessId) });
}

// G3: POST /webhooks/paychangu/billing   BizMate's own PayChangu webhook (set in BizMate's PayChangu dashboard).
// 1) the Signature header must match the raw body (HMAC-SHA256 with PAYCHANGU_WEBHOOK_SECRET), else 401 and nothing happens;
// 2) the body only names a tx_ref, it is never believed: the payment is verified with PayChangu before any plan changes;
// 3) anything that is not one of BizMate's own plan payments (bz-sub-...) is acknowledged and ignored, so an account
//    shared with other products is not disturbed.
// A verification that cannot finish answers 503 so PayChangu retries; the tick sweep and the Check payment button also cover it.
const WEBHOOK_MAX_BYTES = 20000;
const OUR_REF = /^bz-sub-[0-9a-f]{24}$/;
export async function paychanguBillingWebhook(request, env) {
  if (!env.PAYCHANGU_WEBHOOK_SECRET) throw new HttpError("Webhook is not set up", 503);
  const raw = await request.text();
  if (raw.length > WEBHOOK_MAX_BYTES) throw new HttpError("Too large", 413);
  if (!(await verifyWebhookSignature(env.PAYCHANGU_WEBHOOK_SECRET, raw, request.headers.get("Signature")))) {
    console.error("paychangu billing webhook: bad signature");
    throw new HttpError("Invalid signature", 401);
  }
  let body = null;
  try { body = JSON.parse(raw); } catch { throw new HttpError("Bad request", 400); }
  const ref = body && typeof body === "object" ? (body.tx_ref ?? (body.data && body.data.tx_ref)) : null;
  if (typeof ref !== "string" || !OUR_REF.test(ref)) return json({ ok: true });
  if (!paychanguConfigured(env)) throw new HttpError("Online payment is not set up yet", 503);
  try {
    await settlePayment(env, ref);
  } catch (err) {
    console.error("paychangu billing webhook: could not settle", err instanceof Error ? err.message : String(err));
    throw new HttpError("Try again", 503);
  }
  return json({ ok: true });
}
