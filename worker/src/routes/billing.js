import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { billingSummary, startCheckout } from "../lib/billing.js";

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
