import { selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { money } from "./chatFormat.js";

// F7: small shared pieces (no other lib imported, so notify and payments can both use them).

const COD_RE = /\b(cod|cash on delivery|cash at delivery|pay on delivery|pay at delivery|pay when delivered|pay on collection)\b/i;
export const isCodMethod = (text) => COD_RE.test(String(text || ""));
export const COD_LABEL = "Cash on delivery";

export const codQuestion = (order) =>
  `Order #${order.order_no} is cash on delivery (${money(order.total, order.currency)}). Reply YES to confirm this order, or NO to cancel it.`;

// The ways to pay, quoted from the owner's own settings (payment methods). Nothing else, never from the AI.
export async function paymentLines(env, businessId) {
  const bs = await selectOne(env, "business_settings", { business_id: businessId }).catch(() => null);
  return (bs && Array.isArray(bs.payment_methods) ? bs.payment_methods : [])
    .map((m) => String(m || "").replace(/\s+/g, " ").trim().slice(0, 100)).filter(Boolean).slice(0, 5);
}

// ---- payment reference ----
// What the staff type when they mark an order paid: a mobile money or bank transaction reference.
// Never a card number, a phone number or an account number: those are refused, not stored.
const luhn = (digits) => {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
};
export function cleanReference(v) {
  const t = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!t) return "";
  const runs = t.match(/\d[\d -]{11,}\d/g) || [];
  for (const r of runs) {
    const d = r.replace(/\D/g, "");
    if (d.length >= 13 && d.length <= 19 && luhn(d)) throw new HttpError("That looks like a card number. Type only the mobile money or bank transaction reference.", 422);
  }
  if (/^[\d\s+-]+$/.test(t) && t.replace(/\D/g, "").length >= 10) {
    throw new HttpError("That looks like a phone or account number. Type only the transaction reference the payment gave you.", 422);
  }
  return t;
}

// ---- reminder hours ----
export const DEFAULT_REMIND_HOURS = [24, 72];
export function cleanRemindHours(v) {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(/[,\s]+/)).map((x) => String(x).trim()).filter(Boolean);
  const nums = list.map(Number);
  if (!nums.length || nums.length > 3 || nums.some((n) => !Number.isInteger(n) || n < 1 || n > 720)) {
    throw new HttpError("Give 1 to 3 whole numbers of hours (1 to 720), for example 24, 72", 422);
  }
  for (let i = 1; i < nums.length; i++) if (nums[i] <= nums[i - 1]) throw new HttpError("Each reminder must come later than the one before", 422);
  return nums;
}

