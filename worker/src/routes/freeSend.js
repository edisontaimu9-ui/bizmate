import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, selectMany, insertOne, updateOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { verifyWaba } from "./templates.js";
import { cleanNumberId } from "../lib/numberLookup.js";
import { metaError } from "./templateSend.js";
import { parseFreeMessage, buildFreeBody, windowState, FREE_LABELS } from "../lib/freeMessage.js";

// Same small limit as template sends: each recipient costs about 5 subrequests.
const MAX_PER_REQUEST = 5;
const DUP_WINDOW_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function postToMeta(token, phoneNumberId, payload) {
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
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
  } catch {
    return { ok: false, error: "Network error talking to Meta" };
  }
}

// One contact, every check, same record-first pattern as template sends. The
// row goes into template_sends so delivery, read, reply, Problems in the bell
// and the reports all work for free-form messages too.
export async function sendFreeToCustomer(env, opts, id) {
  const { businessId, spec, accessToken, phoneNumberId } = opts;
  const label = FREE_LABELS[spec.kind];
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
    const win = windowState(customer.last_message_at);
    if (!win.open) {
      result.detail = win.detail;
      result.reason = "window";
      return result;
    }
    const built = buildFreeBody(spec, customer, customer.whatsapp_number);
    if (built.error) {
      result.detail = built.error;
      return result;
    }

    const recent = await selectMany(env, "template_sends",
      { business_id: businessId, customer_id: id, template_name: label },
      { order: "created_at.desc", limit: 1 });
    const last = recent[0];
    if (last && (last.status === "pending" || last.status === "accepted") && Date.now() - new Date(last.created_at).getTime() < DUP_WINDOW_MS) {
      result.detail = "The same kind of message was already sent to this contact in the last 10 minutes";
      result.reason = "duplicate";
      return result;
    }

    let row;
    try {
      row = await insertOne(env, "template_sends", { business_id: businessId, customer_id: id, template_name: label, status: "pending" });
    } catch (err) {
      console.error("free send insert failed", err instanceof Error ? err.message : String(err));
      result.outcome = "failed";
      result.detail = "Could not record the send, so nothing was sent";
      return result;
    }

    const sent = await postToMeta(accessToken, phoneNumberId, built.body);
    if (sent.ok) {
      result.outcome = "accepted";
      result.detail = "Accepted by Meta (delivery not confirmed yet)";
    } else {
      result.outcome = "failed";
      result.detail = sent.error;
      console.error("free send failed", sent.error);
    }
    try {
      await updateOne(env, "template_sends", { id: row.id, business_id: businessId },
        sent.ok ? { status: "accepted", wamid: sent.wamid } : { status: "failed", error: sent.error.slice(0, 500) });
    } catch (err) {
      console.error("free send update failed", err instanceof Error ? err.message : String(err));
      result.detail += ". Saving the result failed.";
    }
  } catch (err) {
    console.error("free send error", err instanceof Error ? err.message : String(err));
    result.outcome = "failed";
    result.detail = "Unexpected error";
  }
  return result;
}

// POST /api/messages/send
// { kind, contactIds, text, mediaUrl?, filename?, header?, footer?, buttons?, listButton?, rows?,
//   ctaLabel?, ctaUrl?, fallback? }
// Free-form message to opted-in contacts whose 24 hour window is open. Consent
// and the window are re-checked here, never trusted from the browser.
export async function sendFreeMessage(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const body = await request.json().catch(() => ({}));

  const spec = parseFreeMessage(body);
  const ids = Array.isArray(body.contactIds) ? [...new Set(body.contactIds.map(String))] : [];
  if (ids.length === 0) throw new HttpError("Choose at least one contact", 422);
  if (ids.length > 1) await assertFeature(env, businessId, "campaigns"); // G4b-4: one contact at a time stays open
  if (ids.length > MAX_PER_REQUEST) throw new HttpError(`At most ${MAX_PER_REQUEST} contacts per request`, 422);
  if (!ids.every((id) => UUID_RE.test(id))) throw new HttpError("Invalid contact id", 422);

  const { phoneNumberId, accessToken } = await verifyWaba(env, businessId, cleanNumberId(body.numberId));
  const opts = { businessId, spec, accessToken, phoneNumberId };
  const results = [];
  for (const id of ids) results.push(await sendFreeToCustomer(env, opts, id));
  return json({ kind: spec.kind, results });
}
