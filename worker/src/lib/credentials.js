import { selectOne, selectMany } from "./db.js";
import { numberByPhoneId, defaultNumberForBusiness } from "./numberLookup.js";

// Per-business WhatsApp credentials.
//
// Each business can connect its OWN Meta app: its own access token and app
// secret, stored encrypted (AES-GCM) in whatsapp_accounts. The encryption key
// is the CREDENTIALS_ENCRYPTION_KEY secret (32 random bytes, base64).
//
// "Shared" mode is for numbers you own yourself. Its token, app secret, verify
// token and the list of shared numbers live in the database (platform_whatsapp
// and shared_numbers, managed on the admin page), encrypted the same way, so
// adding a number needs no Worker redeploy. The old env values
// (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, ALLOWED_PHONE_NUMBER_IDS,
// WHATSAPP_APP_SECRET, WHATSAPP_WEBHOOK_VERIFY_TOKEN) are only a fallback and
// can be deleted once the database holds the same values. Every other number
// must have its own stored token.

const ID_RE = /^\d{5,32}$/;
const PREFIX = "v1";

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function importKey(env) {
  const raw = String(env.CREDENTIALS_ENCRYPTION_KEY || "").trim();
  if (!raw) throw new Error("CREDENTIALS_ENCRYPTION_KEY is not set");
  let bytes;
  try {
    bytes = b64ToBytes(raw);
  } catch {
    throw new Error("CREDENTIALS_ENCRYPTION_KEY is not valid base64");
  }
  if (bytes.length !== 32) throw new Error("CREDENTIALS_ENCRYPTION_KEY must decode to exactly 32 bytes");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// `context` (e.g. "<business_id>:access_token") is authenticated but not
// stored, so a ciphertext copied onto another row or field will not decrypt.
export async function encryptSecret(env, plaintext, context) {
  const key = await importKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(context) },
    key,
    enc.encode(plaintext)
  );
  return `${PREFIX}:${bytesToB64(iv)}:${bytesToB64(new Uint8Array(ct))}`;
}

export async function decryptSecret(env, stored, context) {
  const [version, ivB64, ctB64] = String(stored || "").split(":");
  if (version !== PREFIX || !ivB64 || !ctB64) throw new Error("Stored credential has an unknown format");
  const key = await importKey(env);
  const enc = new TextEncoder();
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(ivB64), additionalData: enc.encode(context) },
    key,
    b64ToBytes(ctB64)
  );
  return new TextDecoder().decode(pt);
}

export const tokenContext = (businessId) => `${businessId}:access_token`;
export const secretContext = (businessId) => `${businessId}:app_secret`;

export const PLATFORM_TOKEN_CONTEXT = "platform:access_token";
export const PLATFORM_SECRET_CONTEXT = "platform:app_secret";

// Shared-mode settings, read from the database (env as a fallback) and cached
// for 30 seconds per Worker instance so sends do not hit the database twice.
let sharedCache = { at: 0, cfg: null };

export function clearSharedConfigCache() {
  sharedCache = { at: 0, cfg: null };
}

export async function getSharedConfig(env) {
  if (sharedCache.cfg && Date.now() - sharedCache.at < 30000) return sharedCache.cfg;

  let row = null;
  let rows = [];
  try {
    row = await selectOne(env, "platform_whatsapp", { id: 1 });
    rows = await selectMany(env, "shared_numbers");
  } catch (err) {
    // Tables not created yet: fall back to env only.
    console.error("Shared WhatsApp settings unavailable:", err instanceof Error ? err.message : String(err));
  }

  const numbers = new Set(rows.map((r) => String(r.phone_number_id).trim()));
  for (const n of String(env.ALLOWED_PHONE_NUMBER_IDS || "").split(",")) {
    if (n.trim()) numbers.add(n.trim());
  }
  if (env.WHATSAPP_PHONE_NUMBER_ID) numbers.add(String(env.WHATSAPP_PHONE_NUMBER_ID).trim());

  let accessToken = env.WHATSAPP_ACCESS_TOKEN || null;
  let appSecret = env.WHATSAPP_APP_SECRET || null;
  try {
    if (row && row.access_token_enc) accessToken = await decryptSecret(env, row.access_token_enc, PLATFORM_TOKEN_CONTEXT);
    if (row && row.app_secret_enc) appSecret = await decryptSecret(env, row.app_secret_enc, PLATFORM_SECRET_CONTEXT);
  } catch (err) {
    console.error("Could not decrypt shared WhatsApp credentials:", err instanceof Error ? err.message : String(err));
  }

  const cfg = {
    numbers,
    accessToken,
    appSecret,
    verifyToken: (row && row.verify_token) || env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || null,
  };
  sharedCache = { at: Date.now(), cfg };
  return cfg;
}

// Phone numbers that use the shared token (your own numbers).
export async function isAllowedPhoneNumberId(env, phoneNumberId) {
  if (typeof phoneNumberId !== "string") return false;
  const cfg = await getSharedConfig(env);
  return cfg.numbers.has(phoneNumberId.trim());
}

// The access token to use when sending FROM this phone number. Throws if the
// number is neither one of yours nor connected with its own stored token.
export async function getAccessToken(env, phoneNumberId) {
  const id = typeof phoneNumberId === "string" ? phoneNumberId.trim() : "";
  if (!ID_RE.test(id)) throw new Error("WhatsApp phone number id is required");

  const shared = await getSharedConfig(env);
  if (shared.numbers.has(id)) {
    if (!shared.accessToken) throw new Error("Shared WhatsApp access token is not set");
    return shared.accessToken;
  }

  const account = await numberByPhoneId(env, id); // D1b: whatsapp_numbers, fallback whatsapp_accounts
  if (account && account.status === "connected" && account.access_token_enc) {
    return decryptSecret(env, account.access_token_enc, tokenContext(account.business_id));
  }
  console.error(`WhatsApp: no credentials for phone_number_id ${id}`);
  throw new Error("WhatsApp phone number id is not approved");
}

// Same, looked up from the business (used for media downloads).
export async function getAccessTokenForBusiness(env, businessId) {
  const account = await defaultNumberForBusiness(env, businessId); // D1b
  if (!account || !account.phone_number_id) throw new Error("No WhatsApp number connected");
  return getAccessToken(env, account.phone_number_id);
}
