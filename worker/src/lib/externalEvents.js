import { query, updateOne } from "./db.js";
import { cleanTags } from "../routes/contacts.js";
import { apiErr, clip, rejectUnknown } from "./apiV1.js";
import { findCustomer } from "./externalSend.js";

// I4c: external.order and external.payment from an inbound hook, for shops BizMate does not import from.
// Record only: a history line on the customer's profile and, if asked, one tag. Nothing is sent, no
// BizMate order or payment is made or changed, and the daily message cap does not apply.
const KINDS = { "external.order": "order", "external.payment": "payment" };
const FIELDS = ["event", "customer_id", "phone", "reference", "amount", "currency", "status", "note", "tag"];

const oneLine = (v, max, name) => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number") throw apiErr(`${name} must be text`, 422);
  const s = clip(String(v).replace(/\s+/g, " "), max + 1);
  if (s.length > max) throw apiErr(`${name} is over ${max} characters`, 422);
  return s;
};

export async function recordExternalEvent(env, businessId, hookId, body) {
  rejectUnknown(body, FIELDS);
  const kind = Object.hasOwn(KINDS, body.event) ? KINDS[body.event] : null;
  if (!kind) throw apiErr("event must be external.order or external.payment", 422, "unknown_event");
  const reference = oneLine(body.reference, 60, "reference");
  if (!reference) throw apiErr("reference is required (the order or payment number in your system)", 422);

  let amount = null;
  if (body.amount !== undefined && body.amount !== null && body.amount !== "") {
    amount = typeof body.amount === "number" || typeof body.amount === "string" ? Number(body.amount) : NaN;
    if (!Number.isFinite(amount) || amount < 0 || amount >= 1e12) throw apiErr("amount must be a number of 0 or more, without commas", 422);
  }
  const currency = (oneLine(body.currency, 3, "currency") || "MWK").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw apiErr("currency must be 3 letters, for example MWK", 422);
  const status = oneLine(body.status, 40, "status");
  const note = oneLine(body.note, 500, "note");
  let tag = "";
  if (body.tag !== undefined && body.tag !== null && body.tag !== "") {
    if (typeof body.tag !== "string" || body.tag.includes(",")) throw apiErr("tag must be one tag, as text without commas", 422);
    tag = cleanTags([body.tag])[0] || "";
  }

  const customer = await findCustomer(env, businessId, body);

  // Tag first: adding it twice changes nothing, so a retry after a failed insert is safe.
  let tagged = false;
  if (tag) {
    const have = customer.tags || [];
    const next = cleanTags([...have, tag]);
    if (!next.includes(tag)) throw apiErr("This customer already has the most tags allowed. Remove one, or send without tag.", 422, "too_many_tags");
    if (!have.includes(tag)) await updateOne(env, "customers", { id: customer.id, business_id: businessId }, { tags: next });
    tagged = true;
  }

  const [row] = await query(env,
    "insert into external_events (business_id, customer_id, hook_id, kind, reference, amount, currency, status, note, tag) " +
    "values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7, $8, $9, $10) returning id",
    [businessId, customer.id, hookId, kind, reference, amount, currency, status, note, tag]);
  return { status: 201, body: { data: { id: row.id, customer_id: customer.id, event: body.event, reference, tagged, recorded: true } } };
}
