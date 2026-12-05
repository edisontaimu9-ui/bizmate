import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { HttpError, json } from "../lib/http.js";
import { verifyWaba } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANG_RE = /^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,4})?$/;
const CATEGORIES = ["MARKETING", "UTILITY"];
const MAX_BODY = 1024;
const MAX_HEADER = 60;
const MAX_FOOTER = 60;
const MAX_BTN_TEXT = 25;
const MAX_QUICK = 3;
const MAX_VARS = 10;
const MEDIA_FORMATS = ["IMAGE", "VIDEO", "DOCUMENT"];

function str(v, max) {
  return String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max + 1);
}

// Pure: validates the request and returns the Meta payload. Throws HttpError 422.
// Supported on purpose: text header (no variables), body with {{1}}..{{n}},
// footer, up to 3 quick replies, one link button (static, or {{1}} at the very
// end), one call button. A media header (IMAGE, VIDEO or DOCUMENT) is created
// from a sample handle returned by /api/templates/media-sample; it replaces the
// text header. Named variables are not created here.
export function buildTemplatePayload(input) {
  const i = input && typeof input === "object" ? input : {};
  const bad = (m) => {
    throw new HttpError(m, 422);
  };

  const name = String(i.name ?? "").trim();
  if (!NAME_RE.test(name)) bad("Name: use lowercase letters, numbers and underscores only");
  const category = String(i.category ?? "").toUpperCase();
  if (!CATEGORIES.includes(category)) bad("Category must be MARKETING or UTILITY");
  const language = String(i.language ?? "").trim();
  if (!LANG_RE.test(language)) bad("Language code looks wrong (example: en_US)");

  const components = [];

  const media = i.headerMedia && typeof i.headerMedia === "object" ? i.headerMedia : null;
  const header = str(i.header, MAX_HEADER);
  if (media) {
    const format = String(media.format ?? "").toUpperCase();
    if (!MEDIA_FORMATS.includes(format)) bad("Media header must be IMAGE, VIDEO or DOCUMENT");
    const handle = String(media.handle ?? "").trim();
    if (!handle || handle.length > 2000 || /\s/.test(handle)) bad("Upload a sample file for the media header first");
    if (header) bad("Use either a text header or a media header, not both");
    components.push({ type: "HEADER", format, example: { header_handle: [handle] } });
  } else if (header) {
    if (header.length > MAX_HEADER) bad(`Header is over ${MAX_HEADER} characters`);
    if (header.includes("{{")) bad("Header variables are not supported here");
    components.push({ type: "HEADER", format: "TEXT", text: header });
  }

  const body = str(i.body, MAX_BODY);
  if (!body) bad("Body text is required");
  if (body.length > MAX_BODY) bad(`Body is over ${MAX_BODY} characters`);
  const found = body.match(/\{\{[^}]*\}\}/g) || [];
  const nums = new Set();
  for (const p of found) {
    const m = /^\{\{(\d+)\}\}$/.exec(p);
    if (!m) bad("Variables must be numbered like {{1}}, {{2}}");
    nums.add(Number(m[1]));
  }
  const n = nums.size;
  if (n > MAX_VARS) bad(`At most ${MAX_VARS} variables`);
  for (let k = 1; k <= n; k++) if (!nums.has(k)) bad("Variables must be numbered 1, 2, 3 with no gaps");
  if (n > 0) {
    if (/^\{\{/.test(body) || /\}\}$/.test(body)) bad("Meta does not allow a variable at the very start or end of the body");
    const ex = Array.isArray(i.examples) ? i.examples.map((e) => str(e, 100)) : [];
    if (ex.length !== n || ex.some((e) => !e)) bad(`Give one example value for each of the ${n} variable(s)`);
    components.push({ type: "BODY", text: body, example: { body_text: [ex] } });
  } else {
    components.push({ type: "BODY", text: body });
  }

  const footer = str(i.footer, MAX_FOOTER);
  if (footer) {
    if (footer.length > MAX_FOOTER) bad(`Footer is over ${MAX_FOOTER} characters`);
    if (footer.includes("{{")) bad("Footer variables are not allowed");
    components.push({ type: "FOOTER", text: footer });
  }

  const buttons = [];
  const seen = new Set();
  const addText = (t) => {
    const text = str(t, MAX_BTN_TEXT);
    if (!text) bad("A button needs text");
    if (text.length > MAX_BTN_TEXT) bad(`Button text is over ${MAX_BTN_TEXT} characters`);
    if (text.includes("{{")) bad("Button text cannot hold variables");
    const key = text.toLowerCase();
    if (seen.has(key)) bad("Two buttons have the same text");
    seen.add(key);
    return text;
  };

  const quick = (Array.isArray(i.quickReplies) ? i.quickReplies : []).map((q) => String(q ?? "").trim()).filter(Boolean);
  if (quick.length > MAX_QUICK) bad(`At most ${MAX_QUICK} quick reply buttons`);
  for (const q of quick) buttons.push({ type: "QUICK_REPLY", text: addText(q) });

  const u = i.url && typeof i.url === "object" ? i.url : null;
  if (u && (String(u.text ?? "").trim() || String(u.url ?? "").trim())) {
    const text = addText(u.text);
    const url = String(u.url ?? "").trim();
    if (url.length > 2000 || !/^https:\/\/[^\s{}]+(\{\{1\}\})?$/.test(url)) {
      bad("Link must start with https:// and may only have {{1}} at the very end");
    }
    const btn = { type: "URL", text, url };
    if (url.endsWith("{{1}}")) {
      const example = String(u.example ?? "").trim();
      const prefix = url.slice(0, -5);
      if (!example.startsWith(prefix) || example.length <= prefix.length || /\s/.test(example)) {
        bad("Link example must be the full link with a sample value in place of {{1}}");
      }
      btn.example = [example];
    }
    buttons.push(btn);
  }

  const p = i.phone && typeof i.phone === "object" ? i.phone : null;
  if (p && (String(p.text ?? "").trim() || String(p.number ?? "").trim())) {
    const text = addText(p.text);
    const number = String(p.number ?? "").replace(/[\s-]/g, "");
    if (!/^\+\d{7,15}$/.test(number)) bad("Call button number must look like +265991234567");
    buttons.push({ type: "PHONE_NUMBER", text, phone_number: number });
  }

  if (buttons.length) components.push({ type: "BUTTONS", buttons });

  return { name, language, category, components };
}

export async function postTemplate(token, wabaId, payload) {
  const res = await fetch(`${GRAPH}/${wabaId}/message_templates`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (data && data.error) || {};
    const msg = e.error_user_msg || e.message || `request failed (${res.status})`;
    console.error(`Meta Graph POST message_templates failed: ${res.status} ${e.message || ""}`);
    throw new HttpError(`Meta says: ${msg}`, 502);
  }
  return data;
}

// POST /api/templates/create
export async function createTemplate(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const input = await request.json().catch(() => ({}));
  const payload = buildTemplatePayload(input); // validate before any Meta call
  const { accessToken, wabaId } = await verifyWaba(env, businessId, cleanNumberId(input && input.numberId));
  const data = await postTemplate(accessToken, wabaId, payload);
  return json(
    { id: data.id || null, status: data.status || "PENDING", category: data.category || payload.category, name: payload.name },
    201
  );
}
