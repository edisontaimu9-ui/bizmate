import { HttpError } from "./http.js";

// F8: the words of cart nudges and post-purchase follow-ups, and the settings checks. No database here.

export const DEFAULT_CART_1 = "Hi {name}, you left {items} in your cart. Reply CHECKOUT to finish your order, or MENU to keep browsing.";
export const DEFAULT_CART_2 = "Hi {name}, your cart is still waiting: {items}. Reply CHECKOUT to order it. Reply STOP if you do not want these messages.";
export const DEFAULT_REVIEW = "Hi {name}, we hope you are happy with order #{order}. How did it go? Reply here and tell us, we read every message.";
export const DEFAULT_REORDER_CHAT = "Hi {name}, need more? Reply REORDER and we will rebuild your last order #{order} at today's prices.";
export const DEFAULT_REORDER_PLAIN = "Hi {name}, need more? Reply here and we will help you order again, like your last order #{order}.";

const one = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

export function itemsSummary(lines) {
  const parts = (lines || []).slice(0, 3).map((i) => `${i.qty} x ${one(i.name).slice(0, 40)}`);
  const more = (lines || []).length - 3;
  return parts.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

// Fills {name} (first name, or "there"), {items} and {order}. One line, because a template variable cannot hold line breaks.
export function renderFollowup(text, { name = "", items = "", order = "" } = {}) {
  const first = one(name).split(" ")[0] || "there";
  return one(String(text).replace(/\{name\}/g, first).replace(/\{items\}/g, items).replace(/\{order\}/g, String(order))).slice(0, 900);
}

export const cartNudgeText = (n, custom, vars) => renderFollowup(n === 1 && one(custom) ? custom : n === 1 ? DEFAULT_CART_1 : DEFAULT_CART_2, vars);
export const reviewText = (custom, vars) => renderFollowup(one(custom) ? custom : DEFAULT_REVIEW, vars);
export const reorderText = (custom, canChat, vars) => renderFollowup(one(custom) ? custom : canChat ? DEFAULT_REORDER_CHAT : DEFAULT_REORDER_PLAIN, vars);

const REORDER_WORDS = new Set(["reorder", "re order", "order again", "buy again", "repeat order", "repeat my order"]);
export const isReorderWord = (normalized) => REORDER_WORDS.has(normalized);

// ---- settings checks (return only the keys present in the body) ----
const int = (v, min, max, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(`${what} must be a whole number from ${min} to ${max}`, 422);
  return n;
};
const text = (v, what, max = 500) => {
  const t = String(v ?? "").trim();
  if (t.length > max) throw new HttpError(`${what} can be up to ${max} characters`, 422);
  return t;
};
export function cleanFollowupSettings(b) {
  const d = {};
  for (const k of ["cart_nudge_enabled", "followup_enabled"]) if (k in b) d[k] = !!b[k];
  if ("cart_nudge_hours" in b) d.cart_nudge_hours = int(b.cart_nudge_hours, 1, 48, "Hours before the first cart message");
  if ("review_days" in b) d.review_days = int(b.review_days, 0, 60, "Days before the feedback message (0 to turn it off)");
  if ("reorder_days" in b) d.reorder_days = int(b.reorder_days, 0, 90, "Days before the reorder message (0 to turn it off)");
  if ("cart_nudge_text" in b) d.cart_nudge_text = text(b.cart_nudge_text, "The cart message");
  if ("review_text" in b) d.review_text = text(b.review_text, "The feedback message");
  if ("reorder_text" in b) d.reorder_text = text(b.reorder_text, "The reorder message");
  if ("followup_template" in b) {
    const t = String(b.followup_template ?? "").trim();
    if (t !== "" && !/^[a-z0-9_]{1,100}$/.test(t)) throw new HttpError("A template name uses lower case letters, numbers and underscores only", 422);
    d.followup_template = t;
  }
  return d;
}
