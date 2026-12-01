import { selectOne } from "./db.js";

// Per-business WhatsApp credentials.
//
// Each business can connect its OWN Meta app: its own access token and app
// secret, stored encrypted (AES-GCM) in whatsapp_accounts. The encryption key
// is the CREDENTIALS_ENCRYPTION_KEY secret (32 random bytes, base64).
//
// The Worker-wide WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID /
// ALLOWED_PHONE_NUMBER_IDS still work for numbers you own yourself ("shared"
// mode); every other number must have its own stored token.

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

// Phone numbers that use the Worker-wide token (your own numbers).
export function isAllowedPhoneNumberId(env, phoneNumberId) {
  if (typeof phoneNumberId !== "string") return false;
  const allowed = new Set(
    String(env.ALLOWED_PHONE_NUMBER_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (env.WHATSAPP_PHONE_NUMBER_ID) allowed.add(String(env.WHATSAPP_PHONE_NUMBER_ID).trim());
  return allowed.has(phoneNumberId.trim());
}

// The access token to use when sending FROM this phone number. Throws if the
// number is neither one of yours nor connected with its own stored token.
export async function getAccessToken(env, phoneNumberId) {
  const id = typeof phoneNumberId === "string" ? phoneNumberId.trim() : "";
  if (!ID_RE.test(id)) throw new Error("WhatsApp phone number id is required");

  if (isAllowedPhoneNumberId(env, id)) {
    if (!env.WHATSAPP_ACCESS_TOKEN) throw new Error("WHATSAPP_ACCESS_TOKEN is not set");
    return env.WHATSAPP_ACCESS_TOKEN;
  }

  const account = await selectOne(env, "whatsapp_accounts", { phone_number_id: id });
  if (account && account.status === "connected" && account.access_token_enc) {
    return decryptSecret(env, account.access_token_enc, tokenContext(account.business_id));
  }
  console.error(`WhatsApp: no credentials for phone_number_id ${id}`);
  throw new Error("WhatsApp phone number id is not approved");
}

// Same, looked up from the business (used for media downloads).
export async function getAccessTokenForBusiness(env, businessId) {
  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  if (!account || !account.phone_number_id) throw new Error("No WhatsApp number connected");
  return getAccessToken(env, account.phone_number_id);
}
