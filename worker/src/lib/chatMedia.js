// One place for what a chat may carry: images, voice notes, video and documents.

const MB = 1024 * 1024;

// What the owner can send from the dashboard. Documents are PDF only.
const OWNER_RULES = {
  image: { types: ["image/jpeg", "image/png", "image/webp"], max: 5 * MB, bad: "Only JPEG, PNG or WebP images are supported", big: "Image is too large (max 5 MB)", placeholder: "[Image]" },
  audio: { types: ["audio/mp4", "audio/ogg", "audio/mpeg"], max: 5 * MB, bad: "Only MP3, MP4 or OGG voice notes are supported", big: "Voice note is too large (max 5 MB)", placeholder: "[Voice note]" },
  video: { types: ["video/mp4"], max: 16 * MB, bad: "Only MP4 video is supported", big: "Video is too large (max 16 MB)", placeholder: "[Video]" },
  document: { types: ["application/pdf"], max: 10 * MB, bad: "Only PDF documents can be sent", big: "Document is too large (max 10 MB)", placeholder: "[Document]" },
};

export function ownerMediaKind(value) {
  return Object.prototype.hasOwnProperty.call(OWNER_RULES, value) ? value : "image";
}

export function ownerMediaRule(kind) {
  return OWNER_RULES[ownerMediaKind(kind)];
}

// Files we keep from customers. Anything not listed is refused.
const INBOUND = {
  "image/jpeg": { kind: "image", ext: "jpg" },
  "image/png": { kind: "image", ext: "png" },
  "image/webp": { kind: "image", ext: "webp" },
  "audio/ogg": { kind: "audio", ext: "ogg" },
  "audio/mpeg": { kind: "audio", ext: "mp3" },
  "audio/mp4": { kind: "audio", ext: "m4a" },
  "audio/aac": { kind: "audio", ext: "aac" },
  "audio/amr": { kind: "audio", ext: "amr" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/3gpp": { kind: "video", ext: "3gp" },
  "application/pdf": { kind: "document", ext: "pdf" },
  "application/msword": { kind: "document", ext: "doc" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { kind: "document", ext: "docx" },
  "application/vnd.ms-excel": { kind: "document", ext: "xls" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { kind: "document", ext: "xlsx" },
  "application/vnd.ms-powerpoint": { kind: "document", ext: "ppt" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { kind: "document", ext: "pptx" },
  "text/plain": { kind: "document", ext: "txt" },
  "text/csv": { kind: "document", ext: "csv" },
};
const INBOUND_MAX = { image: 5 * MB, audio: 10 * MB, video: 16 * MB, document: 10 * MB };

export function inboundSpec(mime) {
  const spec = INBOUND[String(mime || "").split(";")[0].trim().toLowerCase()];
  return spec ? { ...spec, max: INBOUND_MAX[spec.kind] } : null;
}

export const INBOUND_KINDS = ["image", "audio", "video", "document"];

export const KIND_WORDS = {
  image: { label: "Image", ack: "image", push: "a photo" },
  audio: { label: "Voice note", ack: "voice note", push: "a voice note" },
  video: { label: "Video", ack: "video", push: "a video" },
  document: { label: "Document", ack: "document", push: "a document" },
};

// A file name that is safe to show and to send: no paths, no control characters.
export function cleanFileName(name, fallback = "document") {
  const base = String(name ?? "").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>"|?*]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
  return base || fallback;
}
