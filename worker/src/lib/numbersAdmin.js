import { query, selectOne, insertOne, updateOne } from "./db.js";
import { encryptSecret, tokenContext, secretContext } from "./credentials.js";
import { numberByPhoneId } from "./numberLookup.js";
import { assertCanAdd } from "./planLimits.js";

// D1c-2: several WhatsApp numbers per business.
// whatsapp_accounts keeps describing the DEFAULT number (the rest of the app still reads
// it); every other number lives only in whatsapp_numbers. Extra numbers always use the
// owner's own Meta credentials (token and app secret), never the shared pool.

export const MAX_NUMBERS = 5;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

function randomHex(bytes) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class NumbersError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

async function twice(fn) {
  try {
    return await fn();
  } catch {
    return fn();
  }
}

// What the owner sees. Never the encrypted token or secret, only whether they exist.
// origin is the Worker's public origin, used to build each own number's webhook URL.
export async function listNumbers(env, businessId, origin) {
  let rows;
  try {
    rows = await query(
      env,
      "SELECT n.id, n.label, n.phone_number_id, n.waba_id, n.status, n.is_default, n.connected_at, " +
        "(n.access_token_enc IS NOT NULL) AS own, n.webhook_key, n.verify_token, " +
        "h.level, h.display_phone_number, h.quality_rating " +
        "FROM whatsapp_numbers n LEFT JOIN number_health h ON h.phone_number_id = n.phone_number_id " +
        "WHERE n.business_id = $1 AND n.status = 'connected' ORDER BY n.is_default DESC, n.created_at",
      [businessId]
    );
  } catch (err) {
    console.error("numbers list failed, using whatsapp_accounts:", msg(err));
    rows = [];
  }
  if (!rows.length) {
    // Table missing or no row yet: show the one number the account has.
    const a = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
    if (a && a.status === "connected" && a.phone_number_id) {
      rows = [{
        id: null, label: null, phone_number_id: a.phone_number_id, waba_id: a.waba_id, status: a.status,
        is_default: true, connected_at: a.connected_at, own: Boolean(a.access_token_enc),
        webhook_key: a.webhook_key, verify_token: a.verify_token, level: null, display_phone_number: null, quality_rating: null,
      }];
    }
  }
  return {
    max: MAX_NUMBERS,
    numbers: rows.map((r) => ({
      id: r.id,
      label: r.label,
      phone_number_id: r.phone_number_id,
      waba_id: r.waba_id,
      is_default: Boolean(r.is_default),
      status: r.status,
      mode: r.own ? "own" : "shared",
      connected_at: r.connected_at,
      level: r.level || null,
      display_phone_number: r.display_phone_number || null,
      quality_rating: r.quality_rating || null,
      webhookUrl: r.own && r.webhook_key && origin ? `${origin}/webhooks/whatsapp/${r.webhook_key}` : undefined,
      verifyToken: r.own && r.webhook_key ? r.verify_token : undefined,
    })),
  };
}

// input: { phoneNumberId, wabaId?, label?, accessToken, appSecret }
// deps.check(token, phoneNumberId) -> { ok, displayPhoneNumber, verifiedName, error }
export async function addNumber(env, businessId, input, deps) {
  const phoneNumberId = String(input.phoneNumberId ?? "").trim();
  if (!/^\d{5,32}$/.test(phoneNumberId)) {
    throw new NumbersError("phoneNumberId is required and must be the numeric Phone number ID from Meta");
  }
  const wabaId = input.wabaId == null || input.wabaId === "" ? null : String(input.wabaId).trim();
  if (wabaId !== null && !/^\d{5,32}$/.test(wabaId)) throw new NumbersError("wabaId must be numeric");
  const label = String(input.label ?? "").trim().slice(0, 60) || null;
  const accessToken = String(input.accessToken ?? "").trim();
  const appSecret = String(input.appSecret ?? "").trim();
  if (!accessToken) throw new NumbersError("Paste your WhatsApp access token from Meta.");
  if (!appSecret) throw new NumbersError("Paste your Meta app secret (App settings, Basic).");
  if (accessToken.length > 1000 || appSecret.length > 200) throw new NumbersError("Token or secret is too long");

  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  if (!account || account.status !== "connected" || !account.phone_number_id) {
    throw new NumbersError("Connect your first WhatsApp number before adding another.", 409);
  }

  const taken = await numberByPhoneId(env, phoneNumberId);
  if (taken) {
    throw new NumbersError(
      taken.business_id === businessId
        ? "This number is already added to your business."
        : "This phone number is already connected to another business.",
      409
    );
  }

  const count = await query(env, "SELECT count(*)::int AS n FROM whatsapp_numbers WHERE business_id = $1", [businessId]);
  if ((count[0] && count[0].n) >= MAX_NUMBERS) {
    throw new NumbersError(`You can connect up to ${MAX_NUMBERS} numbers.`, 409);
  }
  try {
    await assertCanAdd(env, businessId, "numbers"); // G4b-1: plan limit
  } catch (err) {
    if (err && err.status === 409) throw new NumbersError(err.message, 409);
    throw err;
  }

  const check = await deps.check(accessToken, phoneNumberId);
  if (!check.ok) throw new NumbersError(`Meta did not accept these details: ${check.error}`);

  try {
    await insertOne(env, "whatsapp_numbers", {
      business_id: businessId,
      label: label || check.displayPhoneNumber || null,
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      status: "connected",
      is_default: false,
      access_token_enc: await encryptSecret(env, accessToken, tokenContext(businessId)),
      app_secret_enc: await encryptSecret(env, appSecret, secretContext(businessId)),
      verify_token: randomHex(16),
      webhook_key: randomHex(24),
      connected_at: new Date().toISOString(),
    });
  } catch (err) {
    if (/unique|duplicate/i.test(msg(err))) throw new NumbersError("This number was just added. Reload the page.", 409);
    throw err;
  }
}

// Makes one of the business's numbers the default. whatsapp_accounts is updated first (it
// is what the rest of the app reads), then the flags. Safe to run again if a step failed.
export async function makeDefault(env, businessId, numberId) {
  const row = await selectOne(env, "whatsapp_numbers", { id: numberId, business_id: businessId });
  if (!row || row.status !== "connected") throw new NumbersError("Number not found.", 404);
  if (row.is_default) {
    // Already the default; heal whatsapp_accounts in case an earlier try stopped half way.
    const acc = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
    if (acc && acc.phone_number_id === row.phone_number_id) return;
  }
  await twice(() =>
    updateOne(env, "whatsapp_accounts", { business_id: businessId }, {
      phone_number_id: row.phone_number_id,
      waba_id: row.waba_id,
      status: "connected",
      connected_at: row.connected_at,
      access_token_enc: row.access_token_enc,
      app_secret_enc: row.app_secret_enc,
      verify_token: row.verify_token,
      webhook_key: row.webhook_key,
    })
  );
  await twice(() => query(env, "UPDATE whatsapp_numbers SET is_default = false WHERE business_id = $1 AND is_default AND id <> $2", [businessId, numberId]));
  await twice(() => query(env, "UPDATE whatsapp_numbers SET is_default = true WHERE id = $1 AND business_id = $2", [numberId, businessId]));
}

// Removes an extra number. The default number cannot be removed here. Chats that came in on
// it fall back to the default (conversations.number_id goes null).
export async function removeNumber(env, businessId, numberId) {
  const row = await selectOne(env, "whatsapp_numbers", { id: numberId, business_id: businessId });
  if (!row) throw new NumbersError("Number not found.", 404);
  if (row.is_default) {
    throw new NumbersError("This is your default number. Make another number the default first, or use Disconnect to remove every number.", 409);
  }
  await query(env, "DELETE FROM whatsapp_numbers WHERE id = $1 AND business_id = $2 AND NOT is_default", [numberId, businessId]);
  try {
    await query(env, "DELETE FROM number_health WHERE phone_number_id = $1 AND business_id = $2", [row.phone_number_id, businessId]);
  } catch (err) {
    console.error("number_health cleanup failed:", msg(err));
  }
}
