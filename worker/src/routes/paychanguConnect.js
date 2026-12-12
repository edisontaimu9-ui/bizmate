import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { recordActivity } from "../lib/activity.js";
import { selectOne } from "../lib/db.js";
import { decryptSecret } from "../lib/credentials.js";
import { verifyWebhookSignature } from "../lib/paychangu.js";
import { settleOrderPayment, setOnlineSwitch, onlineSwitch } from "../lib/orderPay.js";
import { apiOrigin, appOrigin } from "./billing.js";
import { startConnect, holdToken, pendingConnect, confirmConnect, cancelConnect, connectStatus, checkConnect, disconnect } from "../lib/paychanguConnect.js";

const status = async (env, businessId) => ({ ...(await connectStatus(env, businessId)), online_enabled: await onlineSwitch(env, businessId) });

async function owner(request, env) {
  const { uid } = await requireAuth(request, env);
  return { uid, businessId: await requireBusiness(env, uid, { roles: OWNER }) };
}

export async function getConnect(request, env) {
  const { businessId } = await owner(request, env);
  try {
    return json(await status(env, businessId));
  } catch (err) {
    console.error("connect status failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("Payments connection is not set up yet", 503);
  }
}

// G6c: the owner's on/off switch for online payment. PATCH { enabled: true|false }.
export async function patchConnect(request, env) {
  const { uid, businessId } = await owner(request, env);
  const b = await request.json().catch(() => ({}));
  if (typeof b.enabled !== "boolean") throw new HttpError("enabled must be true or false", 422);
  await setOnlineSwitch(env, businessId, b.enabled);
  await recordActivity(env, businessId, uid, "online_pay_set", { detail: { enabled: b.enabled } });
  return json(await status(env, businessId));
}

export async function postConnect(request, env) {
  const { uid, businessId } = await owner(request, env);
  return json({ url: await startConnect(env, { businessId, uid, apiOrigin: apiOrigin(env) }) });
}

export async function postConnectCheck(request, env) {
  const { businessId } = await owner(request, env);
  return json({ result: await checkConnect(env, businessId), ...(await status(env, businessId)) });
}

export async function deleteConnect(request, env) {
  const { businessId } = await owner(request, env);
  await disconnect(env, businessId);
  return json(await status(env, businessId));
}

const SAFE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const redirect = (to) => new Response(null, { status: 303, headers: { Location: to, ...SAFE } });
const back = (env, result) => redirect(`${appOrigin(env)}/pages/settings.html?paychangu=${result}`);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// PayChangu sends the browser here with the token in the URL. Read it once, then leave the URL.
export async function connectCallback(request, env) {
  try {
    const code = await holdToken(env, new URL(request.url).searchParams);
    return code ? redirect(`${apiOrigin(env)}/connect/paychangu/confirm?c=${code}`) : back(env, "failed");
  } catch (err) {
    console.error("connect callback failed", err instanceof Error ? err.name : "error");
    return back(env, "failed");
  }
}

// The person sees which business gets the access before anything is saved, so a link
// started by someone else cannot silently attach their wallet to another business.
export async function connectConfirmPage(request, env) {
  const code = new URL(request.url).searchParams.get("c") || "";
  const p = await pendingConnect(env, code);
  if (!p) return back(env, "failed");
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Confirm PayChangu</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:0 auto;padding:24px}button{width:100%;padding:14px;margin-top:12px;font-size:16px;border-radius:10px}</style>
<h2>Connect PayChangu</h2>
<p>Allow the BizMate business <b>${esc(p.name)}</b> to take payments into your PayChangu account${p.business_ref ? ` (${esc(p.business_ref)})` : ""}${p.mode === "test" ? ", test mode" : ""}?</p>
<p>If that is not your business, tap Cancel.</p>
<form method="post" action="/connect/paychangu/confirm"><input type="hidden" name="c" value="${esc(code)}">
<button name="do" value="yes">Connect</button><button name="do" value="no">Cancel</button></form>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", ...SAFE } });
}

export async function connectConfirm(request, env) {
  const form = new URLSearchParams((await request.text()).slice(0, 500));
  if (form.get("do") !== "yes") {
    await cancelConnect(env, form.get("c"));
    return back(env, "cancelled");
  }
  return back(env, (await confirmConnect(env, form.get("c"))) ? "connected" : "failed");
}

// G6b: per business webhook. Signature with that business's wh_secret, then verify. The body is only a hint.
export async function connectWebhook(request, env, params) {
  const raw = (await request.text()).slice(0, 20000);
  const a = await selectOne(env, "payment_accounts", { wh_key: params.key });
  const secret = a && (await decryptSecret(env, a.wh_secret_enc, `${a.business_id}:paychangu_wh_secret`));
  if (!a || !(await verifyWebhookSignature(secret, raw, request.headers.get("Signature")))) {
    console.error("connect webhook refused", a ? "bad signature" : "unknown key", request.headers.has("Signature"));
    return json({ ok: false }, 401);
  }
  let body = {};
  try { body = JSON.parse(raw); } catch {}
  await settleOrderPayment(env, body.tx_ref || body.data?.tx_ref, a.business_id);
  console.log("connect webhook ok");
  return json({ ok: true });
}

// The customer's browser comes back here. Nothing is believed from the URL except which payment to verify.
export async function payReturn(request, env) {
  let state = "unknown";
  try { state = await settleOrderPayment(env, new URL(request.url).searchParams.get("tx_ref")); } catch { state = "pending"; }
  const msg = state === "paid" ? "Payment received. Thank you." : "Payment not confirmed yet. If you paid, the business will be told once PayChangu confirms it.";
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Payment</title><p style="font-family:system-ui;padding:24px">${msg} You can return to your chat.</p>`, { headers: { "Content-Type": "text/html; charset=utf-8", ...SAFE } });
}
