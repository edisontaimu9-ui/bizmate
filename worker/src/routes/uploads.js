import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, ANY_ROLE } from "../middleware/requireBusiness.js";
import { createSignedUploadUrl, buildPublicUrl } from "../lib/storage.js";
import { json, HttpError } from "../lib/http.js";

const ALLOWED_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const MAX_NAME_LENGTH = 100;

function safeFileName(name) {
  const trimmed = (name || "file").slice(-MAX_NAME_LENGTH);
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, "_");
}

// POST /api/uploads/sign
// { fileName, contentType, purpose: "product" | "knowledge" | "avatar" }
// Returns a signed URL the browser can PUT the file to directly, plus the
// public URL to save on the product/knowledge_item record afterward.
// The path is always <purpose>s/<business_id>/<uuid>-<filename> — the
// client never controls where in the bucket a file lands, only its name
// and bytes. The Content-Type is part of the signature, so the PUT must
// use exactly the validated contentType. Avatars must be images.
export async function signUpload(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, ANY_ROLE);

  const body = await request.json().catch(() => ({}));
  const { fileName, contentType, purpose } = body;

  if (!["product", "knowledge", "avatar", "chat"].includes(purpose)) {
    throw new HttpError("purpose must be 'product', 'knowledge' or 'avatar'", 422);
  }
  if (role === "agent" && purpose !== "chat") throw new HttpError("Your role does not allow this", 403);
  if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
    throw new HttpError("Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.", 422);
  }
  if ((purpose === "avatar" || purpose === "chat") && !contentType.startsWith("image/")) {
    throw new HttpError("Profile pictures must be JPEG, PNG or WebP images.", 422);
  }

  const path = `${purpose}s/${businessId}/${crypto.randomUUID()}-${safeFileName(fileName)}`;
  const uploadUrl = await createSignedUploadUrl(env, path, contentType);

  return json({
    uploadUrl,
    publicUrl: buildPublicUrl(env, path),
    path,
    contentType,
  });
}

const MB = 1024 * 1024;

// Which files each purpose accepts, and the size limit. Throws a 422 for a type
// that purpose does not take. Chats also carry MP4 video (16 MB) and PDF (10 MB).
export function uploadLimitFor(purpose, contentType) {
  if (purpose === "campaign" && contentType === "image/webp") {
    throw new HttpError("WhatsApp headers accept JPEG or PNG images, or a PDF.", 422);
  }
  const isAudio = purpose === "chat" && ["audio/mp4", "audio/ogg", "audio/mpeg"].includes(contentType);
  // MP4 video: campaign files (template headers, free-form messages) and chats.
  const isVideo = (purpose === "campaign" || purpose === "chat") && contentType === "video/mp4";
  const isChatPdf = purpose === "chat" && contentType === "application/pdf";
  if (!ALLOWED_CONTENT_TYPES.has(contentType) && !isAudio && !isVideo) {
    throw new HttpError(
      purpose === "campaign" ? "Unsupported file type. Allowed: JPEG, PNG, PDF, MP4 video." : purpose === "chat" ? "Unsupported file type. Allowed: JPEG, PNG, WebP, PDF, MP4 video." : "Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.",
      422
    );
  }
  if ((purpose === "avatar" || purpose === "chat") && !contentType.startsWith("image/") && !isAudio && !isVideo && !isChatPdf) {
    throw new HttpError(purpose === "chat" ? "A chat file must be an image, a voice note, MP4 video or a PDF." : "This upload must be a JPEG, PNG or WebP image.", 422);
  }
  // WhatsApp allows video up to 16 MB; other chat and campaign files stay at 5 MB, chat PDFs 10 MB.
  if (isVideo) return 16 * MB;
  if (isChatPdf) return 10 * MB;
  return purpose === "chat" || purpose === "campaign" ? 5 * MB : 10 * MB;
}

// POST /api/uploads/direct?purpose=<purpose>&name=<fileName>
// Raw file bytes in the body, Content-Type = the file's type. The Worker
// validates, stores the file in the bucket itself (server to server, so the
// bucket's browser CORS rules do not matter), and returns the public URL.
// Same path layout and type rules as signUpload.
export async function uploadDirect(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, ANY_ROLE);

  const url = new URL(request.url);
  const purpose = url.searchParams.get("purpose");
  const fileName = url.searchParams.get("name");
  const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();

  if (!["product", "knowledge", "avatar", "chat", "campaign"].includes(purpose)) {
    throw new HttpError("purpose must be 'product', 'knowledge', 'avatar', 'chat' or 'campaign'", 422);
  }
  if (role === "agent" && purpose !== "chat") throw new HttpError("Your role does not allow this", 403);
  const max = uploadLimitFor(purpose, contentType);
  const declared = Number(request.headers.get("content-length"));
  if (!Number.isFinite(declared) || declared <= 0) throw new HttpError("Content-Length is required", 411);
  if (declared > max) throw new HttpError(`File is too large (max ${max / 1024 / 1024} MB).`, 413);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength === 0) throw new HttpError("File is empty", 422);
  if (bytes.byteLength > max) throw new HttpError(`File is too large (max ${max / 1024 / 1024} MB).`, 413);
  if (!looksLike(contentType, bytes)) throw new HttpError("The file does not match its type", 422);

  const path = `${purpose}s/${businessId}/${crypto.randomUUID()}-${safeFileName(fileName)}`;
  const uploadUrl = await createSignedUploadUrl(env, path, contentType);
  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
  if (!put.ok) {
    console.error("direct upload to storage failed", put.status);
    throw new HttpError("Could not store the file. Try again.", 502);
  }
  return json({ publicUrl: buildPublicUrl(env, path), path, contentType }, 201);
}

// Cheap check that the bytes match the declared type (magic numbers).
function looksLike(contentType, buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  const is = (...sig) => sig.every((v, i) => b[i] === v);
  if (contentType === "image/jpeg") return is(0xff, 0xd8, 0xff);
  if (contentType === "image/png") return is(0x89, 0x50, 0x4e, 0x47);
  if (contentType === "image/webp") {
    return is(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  }
  if (contentType === "application/pdf") return is(0x25, 0x50, 0x44, 0x46);
  if (contentType === "video/mp4") return b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
  if (contentType === "audio/mp4") return b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
  if (contentType === "audio/ogg") return is(0x4f, 0x67, 0x67, 0x53);
  if (contentType === "audio/mpeg") return (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
  return false;
}
