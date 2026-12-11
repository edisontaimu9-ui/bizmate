import { HttpError } from "./http.js";
import { cleanNotifyKeys, cleanTemplateName } from "./orderNotify.js";
import { cleanReference, cleanRemindHours } from "./paymentInfo.js";
import { cleanFollowupSettings } from "./followupText.js";

// F1: pure order rules. No database here, so it is easy to test.

export const ORDER_STATUSES = ["draft", "placed", "confirmed", "packed", "out_for_delivery", "delivered", "cancelled"];
export const PAYMENT_STATUSES = ["unpaid", "paid", "cod", "refunded"];
// F1 lets staff set these three by hand. Refunds come with F7.
export const STAFF_PAYMENT_STATUSES = ["unpaid", "paid", "cod"];
export const OPEN_STATUSES = ["placed", "confirmed", "packed", "out_for_delivery"];

export const STATUS_LABEL = {
  draft: "Cart",
  placed: "New",
  confirmed: "Confirmed",
  packed: "Packed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const FORWARD = ["placed", "confirmed", "packed", "out_for_delivery", "delivered"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === "string" && UUID.test(v);

// A cart becomes an order or is dropped. An order only moves forward, in any
// number of steps (a small shop may skip Packed), and can be cancelled until it
// is delivered. Delivered and cancelled orders are final.
export function canMove(from, to) {
  if (from === to) return false;
  if (from === "draft") return to === "placed" || to === "cancelled";
  if (from === "delivered" || from === "cancelled") return false;
  if (to === "cancelled") return FORWARD.includes(from);
  const a = FORWARD.indexOf(from);
  const b = FORWARD.indexOf(to);
  return a >= 0 && b > a;
}

export function nextStatuses(from) {
  return ORDER_STATUSES.filter((s) => canMove(from, s));
}

// Money in cents so 0.1 + 0.2 never shows up on a receipt.
const cents = (n) => Math.round(Number(n) * 100);
export const fromCents = (c) => Math.round(c) / 100;

export function clip(v, max) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}
// Keeps line breaks (an address often has them) but trims and caps.
export function clipText(v, max) {
  return String(v ?? "").replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join("\n").slice(0, max);
}

const MAX_LINES = 50;
const MAX_QTY = 999;

// The items the staff member picked, as { product_id, qty }. Same product twice is added together.
export function cleanLines(items) {
  if (!Array.isArray(items) || items.length === 0) throw new HttpError("Add at least one item", 422);
  if (items.length > MAX_LINES) throw new HttpError(`An order can have at most ${MAX_LINES} different items`, 422);
  const byId = new Map();
  for (const it of items) {
    if (!it || !isUuid(it.product_id)) throw new HttpError("One of the items is not a valid product", 422);
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1) throw new HttpError("Quantities must be whole numbers of 1 or more", 422);
    const total = (byId.get(it.product_id) || 0) + qty;
    if (total > MAX_QTY) throw new HttpError(`At most ${MAX_QTY} of one item`, 422);
    byId.set(it.product_id, total);
  }
  return [...byId].map(([product_id, qty]) => ({ product_id, qty }));
}

// Turns the picked lines plus the business's products into order items with a price snapshot.
// Throws a clear 422 for anything that cannot be sold. Stock is checked again inside the SQL.
export function priceLines(lines, products) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const items = [];
  let currency = null;
  let sum = 0;
  for (const l of lines) {
    const p = byId.get(l.product_id);
    if (!p) throw new HttpError("One of the products no longer exists", 422);
    const name = String(p.name || "").trim();
    if (!p.enabled) throw new HttpError(`${name} is turned off`, 422);
    if (p.availability !== "available") throw new HttpError(`${name} is marked unavailable`, 422);
    const price = Number(p.price);
    if (p.price == null || !Number.isFinite(price) || price <= 0) throw new HttpError(`${name} has no price`, 422);
    if (p.stock_qty != null && Number(p.stock_qty) < l.qty) {
      throw new HttpError(Number(p.stock_qty) <= 0 ? `${name} is out of stock` : `Only ${Number(p.stock_qty)} of ${name} in stock`, 422);
    }
    const cur = String(p.currency || "MWK").toUpperCase();
    if (currency && cur !== currency) throw new HttpError("All items in one order must use the same currency", 422);
    currency = cur;
    const line = cents(price) * l.qty;
    sum += line;
    items.push({
      product_id: p.id,
      name: name.slice(0, 150),
      sku: String(p.sku || "").slice(0, 60),
      unit_price: fromCents(cents(price)),
      qty: l.qty,
      line_total: fromCents(line),
    });
  }
  return { items, subtotal: fromCents(sum), currency: currency || "MWK" };
}

// Order details the staff typed, checked against the business's commerce settings.
export function cleanDetails(body, settings, { partial = false } = {}) {
  const out = {};
  if (!partial || "payment_method" in body) out.payment_method = clip(body.payment_method, 60);
  if (!partial || "delivery_address" in body) out.delivery_address = clipText(body.delivery_address, 500);
  if (!partial || "note" in body) out.note = clipText(body.note, 500);
  if ("tracking_note" in body) out.tracking_note = clipText(body.tracking_note, 300);
  // F7: the mobile money or bank transaction reference (never a card, phone or account number).
  if ("payment_reference" in body) out.payment_reference = cleanReference(body.payment_reference);
  if (!partial && settings && settings.require_address && !out.delivery_address) {
    throw new HttpError("This business asks for a delivery address on every order", 422);
  }
  return out;
}

export function checkMinimum(subtotal, settings) {
  const min = Number(settings && settings.min_order);
  if (Number.isFinite(min) && min > 0 && subtotal < min) {
    throw new HttpError(`The smallest order is ${min}`, 422);
  }
}

export function cleanSettingsPatch(b) {
  const d = {};
  for (const k of ["enabled", "require_address", "browse_enabled", "browse_meta", "chat_orders", "notify_customers", "cod_confirm", "remind_enabled", "stock_auto", "stock_notify", "history_recs"]) {
    if (k in b) {
      if (typeof b[k] !== "boolean") throw new HttpError(`${k} must be true or false`, 422);
      d[k] = b[k];
    }
  }
  // F2: the words that open the product menu. Matched exactly (the whole message), so a question
  // like "is your shop open?" still goes to the assistant.
  if ("browse_keywords" in b) {
    const list = (Array.isArray(b.browse_keywords) ? b.browse_keywords : String(b.browse_keywords ?? "").split(","))
      .map((k) => String(k).replace(/\s+/g, " ").trim().toLowerCase())
      .filter(Boolean);
    if (!list.length || list.length > 20 || list.some((k) => k.length > 60)) throw new HttpError("Give 1 to 20 words, each up to 60 characters", 422);
    d.browse_keywords = [...new Set(list)];
  }
  // F5: which order updates the customer is told about, and the template used outside the 24 hour window.
  if ("notify_statuses" in b) {
    const keys = cleanNotifyKeys(b.notify_statuses);
    if (!keys) throw new HttpError("Unknown update in the list", 422);
    d.notify_statuses = keys;
  }
  if ("notify_template" in b) {
    const t = cleanTemplateName(b.notify_template);
    if (t === null) throw new HttpError("A template name uses lower case letters, numbers and underscores only", 422);
    d.notify_template = t;
  }
  // F7: hours after the order when each payment reminder goes out (1 to 3 of them).
  if ("remind_hours" in b) d.remind_hours = cleanRemindHours(b.remind_hours);
  Object.assign(d, cleanFollowupSettings(b)); // F8
  if ("low_stock_threshold" in b) {
    const n = Number(b.low_stock_threshold);
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new HttpError("The low stock number must be a whole number from 0 (no alerts) up", 422);
    d.low_stock_threshold = n; // F10
  }
  if ("min_order" in b) {
    const n = Number(b.min_order);
    if (!Number.isFinite(n) || n < 0 || n > 100000000) throw new HttpError("The smallest order must be 0 or more", 422);
    d.min_order = Math.round(n * 100) / 100;
  }
  return d;
}

// Product fields added in F1. Returns only the keys present in the body.
export function cleanStockFields(b) {
  const d = {};
  if ("stock_qty" in b) {
    if (b.stock_qty === null || b.stock_qty === "") d.stock_qty = null;
    else {
      const n = Number(b.stock_qty);
      if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new HttpError("Stock must be a whole number from 0 up, or empty if you do not count it", 422);
      d.stock_qty = n;
    }
  }
  if ("sku" in b) d.sku = clip(b.sku, 60);
  return d;
}
