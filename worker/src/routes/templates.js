import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne } from "../lib/db.js";
import { getAccessToken } from "../lib/credentials.js";
import { templateAccountFor, cleanNumberId } from "../lib/numberLookup.js";
import { json, HttpError } from "../lib/http.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const MAX_PAGES = 3;
const ID_RE = /^\d{5,32}$/;

async function graphGet(token, path, params) {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || `request failed (${res.status})`;
    console.error(`Meta Graph GET ${path} failed: ${res.status} ${msg}`);
    throw new HttpError(`Meta says: ${msg}`, 502);
  }
  return data;
}

// Follows paging cursors (not the "next" URL, which can carry a token).
async function graphGetAll(token, path, params) {
  const items = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await graphGet(token, path, after ? { ...params, after } : params);
    if (Array.isArray(data.data)) items.push(...data.data);
    after = data.paging && data.paging.next && data.paging.cursors ? data.paging.cursors.after : null;
    if (!after) break;
  }
  return items;
}

// {{1}}, {{2}} style variables only. Named variables are not supported yet.
function placeholders(text) {
  const all = String(text || "").match(/\{\{[^}]*\}\}/g) || [];
  const nums = new Set();
  let named = false;
  for (const p of all) {
    const m = /^\{\{(\d+)\}\}$/.exec(p);
    if (m) nums.add(Number(m[1]));
    else named = true;
  }
  const size = nums.size;
  const contiguous = [...nums].every((n) => n >= 1 && n <= size);
  return { count: size, named, contiguous };
}

const KNOWN_COMPONENTS = new Set(["HEADER", "BODY", "FOOTER", "BUTTONS"]);

// Can this template be rebuilt exactly by the Create form? Meta replaces ALL
// components on an edit, so anything the form cannot hold must be edited in Meta.
export function editInfoOf(t, comps) {
  const no = (reason) => ({ editable: false, reason, edit: null });
  const status = t.status || "";
  if (!["APPROVED", "REJECTED", "PAUSED"].includes(status)) return no("Only approved, rejected or paused templates can be edited");
  if (!["MARKETING", "UTILITY"].includes(t.category)) return no("Only marketing and utility templates can be edited here");
  const header = comps.find((c) => c && c.type === "HEADER");
  const body = comps.find((c) => c && c.type === "BODY");
  const footer = comps.find((c) => c && c.type === "FOOTER");
  const btnComp = comps.find((c) => c && c.type === "BUTTONS");
  for (const c of comps) if (c && !KNOWN_COMPONENTS.has(c.type)) return no(`Uses a ${c.type} component, edit it in Meta`);
  if (!body || !body.text) return no("Has no body text, edit it in Meta");
  const MEDIA = ["IMAGE", "VIDEO", "DOCUMENT"];
  if (header && header.format !== "TEXT" && !MEDIA.includes(header.format)) return no(`Has a ${header.format || "special"} header, edit it in Meta`);
  if (header && /\{\{/.test(header.text || "")) return no("Has a variable in the header, edit it in Meta");
  if (/\{\{[^}]*\}\}/.test(body.text) && (body.text.match(/\{\{[^}]*\}\}/g) || []).some((p) => !/^\{\{\d+\}\}$/.test(p))) {
    return no("Uses named variables, edit it in Meta");
  }
  const quick = [];
  let url = null;
  let phone = null;
  for (const b of (btnComp && btnComp.buttons) || []) {
    if (b.type === "QUICK_REPLY") quick.push(b.text || "");
    else if (b.type === "URL" && !url) {
      const u = String(b.url || "");
      if (u.includes("{{") && !/^https?:\/\/[^{}\s]+\{\{1\}\}$/.test(u)) return no("Has a link variable the form cannot hold, edit it in Meta");
      url = { text: b.text || "", url: u, example: Array.isArray(b.example) && b.example[0] ? String(b.example[0]) : "" };
    } else if (b.type === "PHONE_NUMBER" && !phone) phone = { text: b.text || "", number: b.phone_number || "" };
    else return no(`Has a ${b.type} button the form cannot hold, edit it in Meta`);
  }
  if (quick.length > 3) return no("Has more than 3 quick reply buttons, edit it in Meta");
  const ex = body.example && Array.isArray(body.example.body_text) && Array.isArray(body.example.body_text[0]) ? body.example.body_text[0].map(String) : [];
  return {
    editable: true,
    reason: null,
    edit: { header: header && header.format === "TEXT" ? header.text || "" : "", headerMedia: header && MEDIA.includes(header.format) ? { format: header.format } : null, body: body.text, footer: footer ? footer.text || "" : "", examples: ex, quickReplies: quick, url, phone },
  };
}

export function shapeTemplate(t) {
  const comps = Array.isArray(t.components) ? t.components : [];
  const find = (type) => comps.find((c) => c && c.type === type);
  const header = find("HEADER");
  const body = find("BODY");
  const footer = find("FOOTER");
  const buttons = find("BUTTONS");

  const mediaHeader =
    header && ["IMAGE", "VIDEO", "DOCUMENT"].includes(header.format) ? header.format : null;
  let unsupported = null;
  let unsupportedBesidesMedia = null;
  const flag = (why, isMedia = false) => {
    if (!unsupported) unsupported = why;
    if (!isMedia && !unsupportedBesidesMedia) unsupportedBesidesMedia = why;
  };
  for (const c of comps) {
    if (c && !KNOWN_COMPONENTS.has(c.type)) flag(`uses a ${c.type} component`);
  }
  if (header) {
    if (header.format !== "TEXT") flag("has a media header", mediaHeader !== null);
    else if (placeholders(header.text).count > 0 || placeholders(header.text).named) flag("has a variable in the header");
  }
  const bodyText = (body && body.text) || "";
  const ph = placeholders(bodyText);
  if (!body || !bodyText) flag("has no body text");
  if (ph.named) flag("uses named variables");
  if (!ph.contiguous) flag("has variables that are not numbered 1, 2, 3...");
  // Link buttons may carry one variable, at the very end of the link
  // (https://shop.example.com/p/{{1}}). Its value is sent after the body
  // variables, see buttonVars and totalVars below.
  const buttonVars = [];
  ((buttons && buttons.buttons) || []).forEach((b, index) => {
    if (b.type === "QUICK_REPLY" || b.type === "PHONE_NUMBER") return;
    if (b.type === "URL") {
      const url = String(b.url || "");
      if (!url.includes("{{")) return;
      if (/^https?:\/\/[^{}\s]+\{\{1\}\}$/.test(url)) {
        buttonVars.push({ index, text: b.text || "", url });
        return;
      }
      flag("has a link button variable that is not a single {{1}} at the end of the link");
      return;
    }
    flag(`has a ${b.type} button`);
  });

  const status = t.status || "UNKNOWN";
  const editInfo = editInfoOf(t, comps);
  return {
    id: t.id ? String(t.id) : null,
    name: t.name || "",
    status,
    category: t.category || "",
    language: t.language || "",
    header: header ? (header.format === "TEXT" ? header.text || "" : `[${header.format || "media"} header]`) : null,
    body: bodyText,
    footer: (footer && footer.text) || null,
    buttons: ((buttons && buttons.buttons) || []).map((b) => ({
      type: b.type || "",
      text: b.text || "",
      url: b.url || null,
      phone: b.phone_number || null,
    })),
    rejectedReason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
    paramCount: ph.count,
    buttonVars,
    totalVars: ph.count + buttonVars.length,
    editable: editInfo.editable,
    editableReason: editInfo.reason,
    edit: editInfo.edit,
    sendable: status === "APPROVED" && !unsupported,
    unsupportedReason: unsupported,
    mediaHeader,
    manualSendable: status === "APPROVED" && !unsupportedBesidesMedia,
    manualUnsupportedReason: unsupportedBesidesMedia,
  };
}

// The waba_id column is free text set by the owner, so it is NOT trusted: we
// first ask Meta which phone numbers live in that WABA and refuse unless this
// business's approved phone_number_id is one of them. Used by listing and sending.
export async function loadVerifiedTemplates(env, businessId, numberId = "") {
  const account = await templateAccountFor(env, businessId, numberId); // D5: empty = default number
  const phoneNumberId = String((account && account.phone_number_id) || "").trim();
  const wabaId = String((account && account.waba_id) || "").trim();

  if (!ID_RE.test(phoneNumberId)) throw new HttpError("Connect a WhatsApp number first", 422);
  if (!ID_RE.test(wabaId)) throw new HttpError("No WhatsApp Business Account ID is saved for this number yet", 422);
  let token;
  try {
    token = await getAccessToken(env, phoneNumberId);
  } catch {
    throw new HttpError("Your WhatsApp connection has no valid credentials. Reconnect on the WhatsApp page.", 403);
  }

  const phones = await graphGetAll(token, `${wabaId}/phone_numbers`, { fields: "id", limit: "100" });
  if (!phones.some((p) => String(p.id) === phoneNumberId)) {
    throw new HttpError("The saved WhatsApp Business Account does not contain your connected phone number", 403);
  }

  const raw = await graphGetAll(token, `${wabaId}/message_templates`, {
    fields: "id,name,status,category,language,components,rejected_reason",
    limit: "100",
  });
  const templates = raw.map(shapeTemplate).sort((a, b) => a.name.localeCompare(b.name));
  return { phoneNumberId, templates, accessToken: token };
}

// Same checks as loadVerifiedTemplates but without listing templates. Used by
// create. Returns the token and the WABA id that was proven to own this number.
export async function verifyWaba(env, businessId, numberId = "") {
  const account = await templateAccountFor(env, businessId, numberId); // D5: empty = default number
  const phoneNumberId = String((account && account.phone_number_id) || "").trim();
  const wabaId = String((account && account.waba_id) || "").trim();
  if (!ID_RE.test(phoneNumberId)) throw new HttpError("Connect a WhatsApp number first", 422);
  if (!ID_RE.test(wabaId)) throw new HttpError("No WhatsApp Business Account ID is saved for this number yet", 422);
  let token;
  try {
    token = await getAccessToken(env, phoneNumberId);
  } catch {
    throw new HttpError("Your WhatsApp connection has no valid credentials. Reconnect on the WhatsApp page.", 403);
  }
  const phones = await graphGetAll(token, `${wabaId}/phone_numbers`, { fields: "id", limit: "100" });
  if (!phones.some((p) => String(p.id) === phoneNumberId)) {
    throw new HttpError("The saved WhatsApp Business Account does not contain your connected phone number", 403);
  }
  return { phoneNumberId, wabaId, accessToken: token };
}

// GET /api/templates   (read-only)
export async function listTemplates(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const numberId = cleanNumberId(new URL(request.url).searchParams.get("number")); // D5
  const { templates } = await loadVerifiedTemplates(env, businessId, numberId);
  return json({ templates });
}
