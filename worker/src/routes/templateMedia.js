import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { HttpError, json } from "../lib/http.js";
import { verifyWaba } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";

const GRAPH = "https://graph.facebook.com/v21.0";

// What Meta accepts as a SAMPLE for a media header, and our own size caps.
const FORMATS = {
  IMAGE: { types: ["image/jpeg", "image/png"], max: 5 * 1024 * 1024 },
  VIDEO: { types: ["video/mp4"], max: 16 * 1024 * 1024 },
  DOCUMENT: { types: ["application/pdf"], max: 10 * 1024 * 1024 },
};

export function formatForType(contentType) {
  for (const [format, f] of Object.entries(FORMATS)) if (f.types.includes(contentType)) return format;
  return null;
}

// Cheap check that the bytes match the declared type (magic numbers).
export function looksLike(contentType, buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  const is = (...sig) => sig.every((v, i) => b[i] === v);
  if (contentType === "image/jpeg") return is(0xff, 0xd8, 0xff);
  if (contentType === "image/png") return is(0x89, 0x50, 0x4e, 0x47);
  if (contentType === "application/pdf") return is(0x25, 0x50, 0x44, 0x46);
  if (contentType === "video/mp4") return b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
  return false;
}

function safeFileName(name) {
  return String(name || "sample").slice(-100).replace(/[^a-zA-Z0-9._-]/g, "_") || "sample";
}

async function graphJson(res, what) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (data && data.error) || {};
    console.error(`Meta Graph ${what} failed: ${res.status} ${e.message || ""}`);
    throw new HttpError(`Meta says: ${e.error_user_msg || e.message || `request failed (${res.status})`}`, 502);
  }
  return data;
}

// The Meta app id is needed for the resumable upload. Optional META_APP_ID
// secret/var wins; otherwise ask Meta which app the token belongs to.
export async function resolveAppId(env, token) {
  const fromEnv = String(env.META_APP_ID || "").trim();
  if (/^\d{5,32}$/.test(fromEnv)) return fromEnv;
  const res = await fetch(`${GRAPH}/app?fields=id`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await graphJson(res, "GET app");
  const id = String((data && data.id) || "");
  if (!/^\d{5,32}$/.test(id)) {
    throw new HttpError("Could not find your Meta app id. Set META_APP_ID on the Worker (Meta app dashboard, App settings, Basic).", 502);
  }
  return id;
}

// Meta resumable upload: open a session on the app, then send the bytes.
// Returns the file handle that goes into a template header example.
export async function uploadSample(token, appId, { bytes, contentType, fileName }) {
  const qs = new URLSearchParams({
    file_length: String(bytes.byteLength),
    file_type: contentType,
    file_name: fileName,
  });
  const start = await graphJson(
    await fetch(`${GRAPH}/${appId}/uploads?${qs}`, { method: "POST", headers: { Authorization: `Bearer ${token}` } }),
    "POST uploads"
  );
  const sessionId = String((start && start.id) || "");
  // Real ids look like upload:MTph...?sig=... (the ?sig part is part of the id).
  if (!/^upload:[^\s/#\\]{1,600}$/.test(sessionId)) throw new HttpError("Meta did not open an upload session", 502);
  const done = await graphJson(
    await fetch(`${GRAPH}/${sessionId}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}`, file_offset: "0", "Content-Type": "application/octet-stream" },
      body: bytes,
    }),
    "POST upload bytes"
  );
  const handle = String((done && done.h) || "");
  if (!handle) throw new HttpError("Meta did not return a file handle", 502);
  return handle;
}

// POST /api/templates/media-sample?name=<fileName>
// Raw file bytes in the body, Content-Type = the file's type. Sends the file to
// Meta's resumable upload API and returns { handle, format, fileName }.
// Nothing is stored on our side.
export async function templateMediaSample(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const format = formatForType(contentType);
  if (!format) throw new HttpError("Sample must be a JPEG or PNG image, an MP4 video or a PDF.", 422);
  const max = FORMATS[format].max;
  const declared = Number(request.headers.get("content-length"));
  if (!Number.isFinite(declared) || declared <= 0) throw new HttpError("Content-Length is required", 411);
  if (declared > max) throw new HttpError(`File is too large (max ${max / 1024 / 1024} MB for this type).`, 413);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength === 0) throw new HttpError("File is empty", 422);
  if (bytes.byteLength > max) throw new HttpError(`File is too large (max ${max / 1024 / 1024} MB for this type).`, 413);
  if (!looksLike(contentType, bytes)) throw new HttpError("The file does not match its type", 422);

  const fileName = safeFileName(new URL(request.url).searchParams.get("name"));
  const { accessToken } = await verifyWaba(env, businessId, cleanNumberId(new URL(request.url).searchParams.get("number")));
  const appId = await resolveAppId(env, accessToken);
  const handle = await uploadSample(accessToken, appId, { bytes, contentType, fileName });
  return json({ handle, format, fileName }, 201);
}
