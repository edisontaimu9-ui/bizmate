import { query, selectOne, insertOne, updateOne } from "./db.js";
import { encryptSecret, decryptSecret, tokenContext, getSharedConfig } from "./credentials.js";
import { numberByPhoneId } from "./numberLookup.js";
import { mirrorAccount } from "./numbersMirror.js";
import { MAX_NUMBERS } from "./numbersAdmin.js";

// D6: connect a WhatsApp number with Meta's Embedded Signup (one tap, no pasting IDs and
// tokens). D7/D8 ride on it: a number that was already on the WhatsApp Business app is
// connected WITHOUT leaving the app (coexistence), and its chat history is requested.
//
// Needs, in worker/wrangler.toml [vars], once Meta has approved BizMate as a Tech Provider:
//   META_APP_ID          the Meta app id
//   META_ES_CONFIG_ID    the Facebook Login for Business configuration id
// and BizMate's own Meta app secret saved on the admin WhatsApp page (shared app secret).
// Until both vars are set the feature is off and nothing in the app changes.

export class EmbeddedError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

const COEXISTENCE_EVENT = "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";
const OK_EVENTS = new Set(["FINISH", COEXISTENCE_EVENT]);
const ID_RE = /^\d{5,32}$/;

export function embeddedConfig(env) {
  const appId = String(env.META_APP_ID || "").trim();
  const configId = String(env.META_ES_CONFIG_ID || "").trim();
  return {
    enabled: ID_RE.test(appId) && ID_RE.test(configId),
    appId: ID_RE.test(appId) ? appId : null,
    configId: ID_RE.test(configId) ? configId : null,
    version: String(env.META_GRAPH_VERSION || "v25.0").trim(),
  };
}

function msgOf(err) {
  return err instanceof Error ? err.message : String(err);
}

async function graph(env, path, { token, method = "GET", body, params } = {}) {
  const cfg = embeddedConfig(env);
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  let res;
  try {
    res = await fetch(`https://graph.facebook.com/${cfg.version}/${path}${qs}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new EmbeddedError("Could not reach Meta. Try again.", 502);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = (data && data.error && data.error.message) || `Meta returned ${res.status}`;
    throw new EmbeddedError(m, res.status === 401 || res.status === 403 ? 422 : 502);
  }
  return data;
}

async function exchangeCode(env, code) {
  const cfg = embeddedConfig(env);
  const secret = (await getSharedConfig(env)).appSecret;
  if (!secret) throw new EmbeddedError("BizMate's Meta app secret is not saved yet. Save it on the admin WhatsApp page first.", 503);
  const data = await graph(env, "oauth/access_token", {
    params: { client_id: cfg.appId, client_secret: secret, code },
  });
  if (!data.access_token) throw new EmbeddedError("Meta did not return an access token. Start the connection again.");
  return String(data.access_token);
}

function randomPin() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(n).padStart(6, "0");
}

// input: { code, event, wabaId, phoneNumberId? } straight from the browser's Embedded Signup
// callbacks. The owner is already checked by the route. Returns a short summary.
export async function onboardEmbedded(env, businessId, input) {
  if (!embeddedConfig(env).enabled) throw new EmbeddedError("Connecting with Facebook is not switched on yet.", 503);

  const code = String(input.code ?? "").trim();
  const event = String(input.event ?? "FINISH");
  const wabaId = String(input.wabaId ?? "").trim();
  let phoneNumberId = String(input.phoneNumberId ?? "").trim();
  if (!code || code.length > 2000) throw new EmbeddedError("Meta did not send the sign in code. Start again.");
  if (!OK_EVENTS.has(event)) throw new EmbeddedError("This kind of sign in is not supported here.");
  if (!ID_RE.test(wabaId)) throw new EmbeddedError("Meta did not send the WhatsApp Business Account id. Start again.");
  if (phoneNumberId && !ID_RE.test(phoneNumberId)) throw new EmbeddedError("The phone number id from Meta is not valid.");

  // The code lives only 30 seconds: exchange it first.
  const token = await exchangeCode(env, code);

  // A number that came from the Business app returns only the account id: ask Meta for the number.
  if (!phoneNumberId) {
    const list = await graph(env, `${wabaId}/phone_numbers`, { token, params: { fields: "id,display_phone_number,verified_name" } });
    const first = list && Array.isArray(list.data) ? list.data[0] : null;
    if (!first || !ID_RE.test(String(first.id))) {
      throw new EmbeddedError("Meta has not listed the phone number yet. Wait a minute and try again.");
    }
    phoneNumberId = String(first.id);
  }

  const taken = await numberByPhoneId(env, phoneNumberId);
  if (taken && taken.business_id !== businessId) {
    throw new EmbeddedError("This phone number is already connected to another business.", 409);
  }

  const info = await graph(env, phoneNumberId, { token, params: { fields: "display_phone_number,verified_name,is_on_biz_app,platform_type" } });
  const coexistence = event === COEXISTENCE_EVENT || info.is_on_biz_app === true;
  const label = String(info.display_phone_number || info.verified_name || "").slice(0, 60) || null;

  await graph(env, `${wabaId}/subscribed_apps`, { token, method: "POST" });

  // A number that is also on the Business app is already registered: registering it again
  // would break that. Any other number is registered for Cloud API with a new PIN.
  let pinEnc = null;
  if (!coexistence) {
    const pin = randomPin();
    try {
      await graph(env, `${phoneNumberId}/register`, { token, method: "POST", body: { messaging_product: "whatsapp", pin } });
      pinEnc = await encryptSecret(env, pin, `${businessId}:register_pin`);
    } catch (err) {
      if (!/already|registered/i.test(msgOf(err))) throw err;
    }
  }

  const tokenEnc = await encryptSecret(env, token, tokenContext(businessId));
  await saveNumber(env, businessId, { phoneNumberId, wabaId, label, tokenEnc, pinEnc, coexistence, mine: taken });

  let historyRequested = false;
  if (coexistence && event === COEXISTENCE_EVENT) historyRequested = await requestSync(env, businessId, phoneNumberId, token);
  return { phoneNumberId, displayPhoneNumber: info.display_phone_number || null, coexistence, historyRequested };
}

async function saveNumber(env, businessId, n) {
  const now = new Date().toISOString();
  const acct = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  const isDefaultNumber = Boolean(acct && acct.phone_number_id === n.phoneNumberId);
  const hasDefault = Boolean(acct && acct.status === "connected" && acct.phone_number_id);

  if (isDefaultNumber || !hasDefault) {
    // The business's main number (the one the rest of the app reads): whatsapp_accounts
    // first, then the mirror, then the Facebook flags on the mirrored row.
    const data = {
      phone_number_id: n.phoneNumberId,
      waba_id: n.wabaId,
      status: "connected",
      connected_at: now,
      access_token_enc: n.tokenEnc,
      app_secret_enc: null,
      verify_token: null,
      webhook_key: null,
    };
    const saved = acct
      ? await updateOne(env, "whatsapp_accounts", { business_id: businessId }, data)
      : await insertOne(env, "whatsapp_accounts", { business_id: businessId, ...data });
    const ok = await mirrorAccount(env, saved, { previous: acct && acct.phone_number_id });
    if (!ok) throw new EmbeddedError("Could not save the connection. Try again.", 500);
    await flagEmbedded(env, businessId, n);
    return;
  }

  // An extra number, or a reconnect of one.
  const existing = n.mine && n.mine.business_id === businessId ? n.mine : null;
  if (existing) {
    await query(
      env,
      "update whatsapp_numbers set waba_id = $3, status = 'connected', access_token_enc = $4, connection = 'embedded', coexistence = $5, " +
        "register_pin_enc = coalesce($6, register_pin_enc), connected_at = $7::timestamptz, label = coalesce(label, $8) " +
        "where business_id = $1::uuid and phone_number_id = $2",
      [businessId, n.phoneNumberId, n.wabaId, n.tokenEnc, n.coexistence, n.pinEnc, now, n.label]
    );
    return;
  }
  const count = await query(env, "select count(*)::int as n from whatsapp_numbers where business_id = $1::uuid", [businessId]);
  if ((count[0] && count[0].n) >= MAX_NUMBERS) throw new EmbeddedError(`You can connect up to ${MAX_NUMBERS} numbers.`, 409);
  try {
    await insertOne(env, "whatsapp_numbers", {
      business_id: businessId,
      label: n.label,
      phone_number_id: n.phoneNumberId,
      waba_id: n.wabaId,
      status: "connected",
      is_default: false,
      access_token_enc: n.tokenEnc,
      connection: "embedded",
      coexistence: n.coexistence,
      register_pin_enc: n.pinEnc,
      connected_at: now,
    });
  } catch (err) {
    if (/unique|duplicate/i.test(msgOf(err))) throw new EmbeddedError("This number was just added. Reload the page.", 409);
    if (/connection|coexistence|register_pin/.test(msgOf(err))) {
      throw new EmbeddedError("The database is not ready yet. Run the D6 to D8 SQL first.", 503);
    }
    throw err;
  }
}

async function flagEmbedded(env, businessId, n) {
  try {
    await query(
      env,
      "update whatsapp_numbers set connection = 'embedded', coexistence = $3, register_pin_enc = coalesce($4, register_pin_enc), " +
        "label = coalesce(label, $5) where business_id = $1::uuid and phone_number_id = $2",
      [businessId, n.phoneNumberId, n.coexistence, n.pinEnc, n.label]
    );
  } catch (err) {
    throw new EmbeddedError("The database is not ready yet. Run the D6 to D8 SQL first.", 503);
  }
}

// Asks Meta for the owner's contacts, then the chat history. Meta allows each ONCE per
// onboarding and only within 24 hours of it. Returns true when the history request was
// accepted; the data then arrives on the webhook (lib/coexistenceWebhook.js).
async function requestSync(env, businessId, phoneNumberId, token) {
  const mark = (status) =>
    query(
      env,
      "update whatsapp_numbers set history_status = $3, history_progress = 0, history_threads = 0, history_messages = 0, history_updated_at = now() " +
        "where business_id = $1::uuid and phone_number_id = $2",
      [businessId, phoneNumberId, status]
    ).catch((err) => console.error("history status not saved:", msgOf(err)));
  try {
    await graph(env, `${phoneNumberId}/smb_app_data`, { token, method: "POST", body: { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" } });
    await graph(env, `${phoneNumberId}/smb_app_data`, { token, method: "POST", body: { messaging_product: "whatsapp", sync_type: "history" } });
    await mark("requested");
    return true;
  } catch (err) {
    console.error("history sync request failed:", msgOf(err));
    await mark("failed");
    return false;
  }
}

// POST /api/whatsapp/embedded/sync: try the two sync requests again (owner presses Retry).
export async function retrySync(env, businessId, phoneNumberId) {
  const row = await selectOne(env, "whatsapp_numbers", { business_id: businessId, phone_number_id: phoneNumberId });
  if (!row || row.status !== "connected" || row.connection !== "embedded" || !row.coexistence) {
    throw new EmbeddedError("This number is not connected through Facebook with the WhatsApp Business app.", 404);
  }
  const token = await decryptSecret(env, row.access_token_enc, tokenContext(businessId));
  const ok = await requestSync(env, businessId, phoneNumberId, token);
  if (!ok) {
    throw new EmbeddedError("Meta did not accept the request. Meta allows it once, within 24 hours of connecting. To import again, connect the number again with Facebook.", 409);
  }
}

// What the WhatsApp page needs: only numbers connected through Facebook. A missing column
// (SQL not run) means none, never an error.
export async function embeddedStatus(env, businessId) {
  try {
    const rows = await query(
      env,
      "select phone_number_id, label, status, coexistence, history_status, history_progress, history_threads, history_messages, history_updated_at " +
        "from whatsapp_numbers where business_id = $1::uuid and connection = 'embedded' order by created_at",
      [businessId]
    );
    return { sqlReady: true, numbers: rows };
  } catch (err) {
    return { sqlReady: false, numbers: [] };
  }
}
