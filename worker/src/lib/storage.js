// Neon Object Storage (S3-compatible). The browser PUTs file bytes directly
// to a SigV4 presigned URL the Worker generates; the Worker never handles
// raw file data. Path-style addressing: ${S3_ENDPOINT}/bizmate/<path>.
// Plain Web Crypto, no SDK. Paths are built server-side (routes/uploads.js).
const BUCKET = "bizmate";
const EXPIRES_SECONDS = 300;
const enc = new TextEncoder();

function need(env) {
  for (const k of ["S3_ENDPOINT", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]) {
    if (!env[k]) throw new Error(`Storage misconfigured: ${k} not set`);
  }
}

const hex = (buf) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(str) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(str)));
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

// RFC 3986 encode (what SigV4 requires)
const uriEncode = (s) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

const encodePath = (p) => p.split("/").map(uriEncode).join("/");

function base(env) {
  if (!/^https:\/\//i.test(env.S3_ENDPOINT)) throw new Error("S3_ENDPOINT must be https");
  return env.S3_ENDPOINT.replace(/\/+$/, "");
}

function cleanPath(p) {
  const clean = String(p).replace(/^\/+/, "");
  if (clean.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw new Error("Invalid object path");
  }
  return clean;
}

async function presign(env, method, rawPath, contentType) {
  need(env);
  const path = cleanPath(rawPath);
  const host = new URL(base(env)).host;
  const canonicalUri = `/${BUCKET}/${encodePath(path)}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${env.S3_REGION}/s3/aws4_request`;

  const params = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${env.S3_ACCESS_KEY_ID}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(EXPIRES_SECONDS),
    "X-Amz-SignedHeaders": contentType ? "content-type;host" : "host",
  };
  const query = Object.keys(params)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(params[k])}`)
    .join("&");

  const canonicalRequest = [
    method,
    canonicalUri,
    query,
    (contentType ? `content-type:${contentType}\n` : "") + `host:${host}\n`,
    contentType ? "content-type;host" : "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  let key = await hmac(enc.encode("AWS4" + env.S3_SECRET_ACCESS_KEY), date);
  key = await hmac(key, env.S3_REGION);
  key = await hmac(key, "s3");
  key = await hmac(key, "aws4_request");
  const signature = hex(await hmac(key, stringToSign));

  return `${base(env)}${canonicalUri}?${query}&X-Amz-Signature=${signature}`;
}

// contentType is signed: the browser must PUT with exactly this Content-Type.
export async function createSignedUploadUrl(env, path, contentType) {
  return presign(env, "PUT", path, contentType);
}

// Bucket is public_read, so no signing needed.
export function buildPublicUrl(env, path) {
  need(env);
  return `${base(env)}/${BUCKET}/${encodePath(cleanPath(path))}`;
}

export async function deleteObject(env, path) {
  const url = await presign(env, "DELETE", path);
  const res = await fetch(url, { method: "DELETE" });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Storage delete failed: ${res.status} ${await res.text()}`);
  }
}

// Reverse of buildPublicUrl: returns the object path, or null if the URL
// does not point at our bucket.
export function pathFromPublicUrl(env, url) {
  if (typeof url !== "string") return null;
  const prefix = `${base(env)}/${BUCKET}/`;
  if (!url.startsWith(prefix)) return null;
  try {
    return cleanPath(decodeURIComponent(url.slice(prefix.length).split("?")[0]));
  } catch {
    return null;
  }
}

// True only if `url` is a file in OUR bucket inside <folder>/<businessId>/.
// Used to stop clients storing arbitrary external URLs (or another
// business's files) in image_url / file_url fields.
export function isOwnedFileUrl(env, url, folder, businessId) {
  const path = pathFromPublicUrl(env, url);
  return !!path && path.startsWith(`${folder}/${businessId}/`);
}
