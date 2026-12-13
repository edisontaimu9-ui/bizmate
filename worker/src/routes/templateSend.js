import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, selectMany, insertOne, updateOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { loadVerifiedTemplates } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";

// Kept small on purpose: each recipient costs several subrequests (customer
// lookup, duplicate check, insert, Meta send, update) and Workers cap those.
const MAX_PER_REQUEST = 5;
const DUP_WINDOW_MS = 10 * 60 * 1000;
const MAX_VARS = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANG_RE = /^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,4})?$/;
const MODES = ["name", "field", "text"];

function clean(v, max = 200) {
  // Template parameters may not contain newlines, tabs or runs of 4+ spaces.
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function parseVariables(input, expected) {
  if (!Array.isArray(input) || input.length !== expected || input.length > MAX_VARS) {
    throw new HttpError(`This template needs exactly ${expected} variable(s)`, 422);
  }
  return input.map((v, i) => {
    const mode = v && v.mode;
    if (!MODES.includes(mode)) throw new HttpError(`Variable {{${i + 1}}}: choose name, field or text`, 422);
    const value = clean(v.value, 200);
    const fallback = clean(v.fallback, 200);
    if ((mode === "field" || mode === "text") && !value) {
      throw new HttpError(`Variable {{${i + 1}}}: a value is required`, 422);
    }
    return { mode, value, fallback };
  });
}

function customFieldsOf(customer) {
  let cf = customer.custom_fields;
  if (typeof cf === "string") {
    try {
      cf = JSON.parse(cf);
    } catch {
      cf = null;
    }
  }
  return cf && typeof cf === "object" ? cf : {};
}

function resolveParam(spec, customer) {
  let v = "";
  if (spec.mode === "name") v = customer.name || "";
  else if (spec.mode === "field") v = customFieldsOf(customer)[spec.value] ?? "";
  else v = spec.value;
  return clean(v) || spec.fallback;
}

export function metaError(raw, status) {
  let msg = String(raw || "").slice(0, 300);
  try {
    const j = JSON.parse(raw);
    if (j && j.error && j.error.message) {
      msg = j.error.message + (j.error.code ? ` (code ${j.error.code})` : "");
    }
  } catch {
    // keep raw text
  }
  return `Meta ${status}: ${msg}`;
}

// Validates the header file the owner chose for a media-header template.
// Meta fetches the file itself, so it must be a public https link.
export function parseHeaderMedia(input, tpl) {
  if (!tpl.mediaHeader) return null;
  const raw = input && typeof input.url === "string" ? input.url.trim() : "";
  if (!raw) throw new HttpError(`This template needs a header ${tpl.mediaHeader.toLowerCase()}: add a link or upload a file`, 422);
  if (raw.length > 2000) throw new HttpError("The header file link is too long", 422);
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError("The header file link is not a valid URL", 422);
  }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) {
    throw new HttpError("The header file link must be a public https link", 422);
  }
  let filename = "";
  if (tpl.mediaHeader === "DOCUMENT") {
    const last = decodeURIComponent(u.pathname.split("/").pop() || "").replace(/^[0-9a-f-]{36}-/i, "");
    filename = String((input && input.filename) || last || "document.pdf")
      .replace(/[^a-zA-Z0-9._ -]/g, "_")
      .slice(0, 100);
  }
  return { format: tpl.mediaHeader, url: u.href, filename };
}

// For stored sends (scheduled rows and drip steps). The saved header file is
// checked again at send time against the template as it is now.
export function storedHeaderMedia(raw, tpl) {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      v = null;
    }
  }
  return parseHeaderMedia(v && typeof v === "object" ? v : null, tpl);
}

// A link button variable is appended to the end of the link, so it must be URL safe.
function urlSuffix(v) {
  return String(v).split("/").map(encodeURIComponent).join("/").slice(0, 500);
}

// The "template" object Meta expects, with an optional media header.
export function buildTemplate(tpl, params, headerMedia) {
  const template = { name: tpl.name, language: { code: tpl.language } };
  const components = [];
  if (headerMedia) {
    const kind = headerMedia.format.toLowerCase();
    const file = { link: headerMedia.url };
    if (kind === "document" && headerMedia.filename) file.filename = headerMedia.filename;
    components.push({ type: "header", parameters: [{ type: kind, [kind]: file }] });
  }
  const bodyParams = params.slice(0, tpl.paramCount);
  if (bodyParams.length) {
    components.push({ type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) });
  }
  // Link button variables follow the body variables in the same list.
  (tpl.buttonVars || []).forEach((b, k) => {
    const v = params[tpl.paramCount + k];
    if (v === undefined) return;
    components.push({ type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: urlSuffix(v) }] });
  });
  if (components.length) template.components = components;
  return template;
}

export async function sendOne(token, phoneNumberId, to, tpl, params, headerMedia) {
  const template = buildTemplate(tpl, params, headerMedia);
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template }),
    });
    const raw = await res.text();
    if (!res.ok) return { ok: false, error: metaError(raw, res.status) };
    let data = {};
    try {
      data = JSON.parse(raw);
    } catch {
      // accepted but unreadable body: still accepted
    }
    return { ok: true, wamid: (data && data.messages && data.messages[0] && data.messages[0].id) || null };
  } catch (err) {
    return { ok: false, error: "Network error talking to Meta" };
  }
}

// Sends one template to one contact with every safety check. Shared by the
// manual send and the scheduler so they cannot drift apart.
export async function sendToCustomer(env, opts, id) {
  const { businessId, templateName, language, tpl, specs, accessToken, phoneNumberId, headerMedia, batchId, sequenceId, sequenceStep } = opts;
  const result = { contactId: id, name: null, number: null, outcome: "skipped", detail: "" };
  try {
    const customer = await selectOne(env, "customers", { id, business_id: businessId });
    if (!customer) {
      result.detail = "Contact not found";
      return result;
    }
    if (!customer.whatsapp_number) {
      result.detail = "No WhatsApp number (website chat contact)";
      return result;
    }
    result.name = customer.name || null;
    result.number = customer.whatsapp_number;
    if (customer.opt_in_status !== "opted_in") {
      result.detail = `Not opted in (${customer.opt_in_status || "unknown"})`;
      return result;
    }

    const params = specs.map((s) => resolveParam(s, customer));
    const missing = params.findIndex((p) => !p);
    if (missing !== -1) {
      result.detail = missing < tpl.paramCount ? `No value for {{${missing + 1}}} and no fallback` : "No value for the link button variable and no fallback";
      return result;
    }

    const recent = await selectMany(
      env,
      "template_sends",
      { business_id: businessId, customer_id: id, template_name: templateName },
      { order: "created_at.desc", limit: 1 }
    );
    const last = recent[0];
    if (
      last &&
      (last.status === "pending" || last.status === "accepted") &&
      Date.now() - new Date(last.created_at).getTime() < DUP_WINDOW_MS
    ) {
      result.detail = "Same template already sent to this contact in the last 10 minutes";
      result.reason = "duplicate";
      return result;
    }

    // Record first, send second, update third. If the Worker dies after
    // Meta accepts, the row stays "pending" instead of the send vanishing.
    let row;
    try {
      // J6: which scheduled batch or drip sequence step this send belongs to. The columns are only
      // written when set, so a manual send does not need them.
      const origin = {};
      if (batchId) origin.batch_id = String(batchId);
      if (sequenceId) {
        origin.sequence_id = String(sequenceId);
        if (Number.isFinite(Number(sequenceStep))) origin.sequence_step = Number(sequenceStep);
      }
      row = await insertOne(env, "template_sends", {
        business_id: businessId,
        customer_id: id,
        template_name: templateName,
        language,
        status: "pending",
        ...origin,
      });
    } catch (err) {
      console.error("template_sends insert failed", err instanceof Error ? err.message : String(err));
      result.outcome = "failed";
      result.detail = "Could not record the send, so nothing was sent";
      return result;
    }

    const sent = await sendOne(accessToken, phoneNumberId, customer.whatsapp_number, tpl, params, headerMedia || null);
    if (sent.ok) {
      result.outcome = "accepted";
      result.detail = "Accepted by Meta (delivery not confirmed yet)";
    } else {
      result.outcome = "failed";
      result.detail = sent.error;
      console.error("template send failed", sent.error);
    }
    try {
      await updateOne(env, "template_sends", { id: row.id, business_id: businessId },
        sent.ok ? { status: "accepted", wamid: sent.wamid } : { status: "failed", error: sent.error.slice(0, 500) });
    } catch (err) {
      console.error("template_sends update failed", err instanceof Error ? err.message : String(err));
      result.detail += ". Saving the result failed.";
    }
  } catch (err) {
    console.error("template send error", err instanceof Error ? err.message : String(err));
    result.outcome = "failed";
    result.detail = "Unexpected error";
  }
  return result;
}

// POST /api/templates/send
// { templateName, language, contactIds: [uuid], variables: [{mode, value, fallback}], headerMedia?: {url, filename} }
// Sends one APPROVED template to opted-in contacts only. Consent, template
// status and duplicates are all re-checked here, never trusted from the browser.
export async function sendTemplate(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));

  const templateName = String(body.templateName || "");
  const language = String(body.language || "");
  if (!NAME_RE.test(templateName)) throw new HttpError("Invalid template name", 422);
  if (!LANG_RE.test(language)) throw new HttpError("Invalid template language", 422);

  const ids = Array.isArray(body.contactIds) ? [...new Set(body.contactIds.map(String))] : [];
  if (ids.length === 0) throw new HttpError("Choose at least one contact", 422);
  if (ids.length > 1) await assertFeature(env, businessId, "campaigns"); // G4b-4: one contact at a time stays open
  if (ids.length > MAX_PER_REQUEST) throw new HttpError(`At most ${MAX_PER_REQUEST} contacts per request`, 422);
  if (!ids.every((id) => UUID_RE.test(id))) throw new HttpError("Invalid contact id", 422);

  const { phoneNumberId, templates, accessToken } = await loadVerifiedTemplates(env, businessId, cleanNumberId(body.numberId));
  const tpl = templates.find((t) => t.name === templateName && t.language === language);
  if (!tpl) throw new HttpError("Template not found in your WhatsApp Business Account", 404);
  if (tpl.status !== "APPROVED") throw new HttpError(`Template is ${tpl.status}, not APPROVED`, 422);
  if (!tpl.manualSendable) throw new HttpError(`This template cannot be sent from BizMate yet: it ${tpl.manualUnsupportedReason}`, 422);

  const specs = parseVariables(body.variables ?? [], tpl.totalVars);
  const headerMedia = parseHeaderMedia(body.headerMedia, tpl);

  const opts = { businessId, templateName, language, tpl, specs, accessToken, phoneNumberId, headerMedia };
  const results = [];
  for (const id of ids) results.push(await sendToCustomer(env, opts, id));

  return json({ template: templateName, language, results });
}
