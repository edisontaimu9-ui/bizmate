// Server copy of public/js/segments.js matchesSegment: a contact matches when
// it has ALL the tags, every custom field equals its value (trimmed,
// case-insensitive) and, F6, the purchase rules hold. Keep the two in step.
export function parseJson(v, fallback) {
  if (typeof v === "string") {
    try {
      return JSON.parse(v);
    } catch {
      return fallback;
    }
  }
  return v === null || v === undefined ? fallback : v;
}

// F6: purchase rules of a segment. All three are optional and all must hold:
//   bought: "yes" (has at least one order) or "no" (never ordered)
//   spent_over: total of the person's orders is MORE than this number
//   last_before: "YYYY-MM-DD", the last order was before that day (Malawi time); someone who never
//                ordered has no last order, so they do not match
// An order counts when it was placed and not cancelled. Returns null when nothing valid is set.
export function cleanPurchase(v) {
  const o = parseJson(v, null);
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const out = {};
  if (o.bought === "yes" || o.bought === "no") out.bought = o.bought;
  const n = o.spent_over === "" || o.spent_over == null ? NaN : Number(o.spent_over);
  if (Number.isFinite(n) && n >= 0 && n <= 1e12) out.spent_over = Math.round(n * 100) / 100;
  const d = String(o.last_before || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(d + "T00:00:00+02:00").getTime())) out.last_before = d;
  return Object.keys(out).length ? out : null;
}

export function parseRules(v) {
  const o = parseJson(v, {});
  const r = o && typeof o === "object" ? o : {};
  const out = { tags: Array.isArray(r.tags) ? r.tags : [], fields: Array.isArray(r.fields) ? r.fields : [] };
  const p = cleanPurchase(r.purchase);
  if (p) out.purchase = p;
  return out;
}

const NO_ORDERS = { order_count: 0, total_spent: 0, last_order_at: null };

// stats = { order_count, total_spent, last_order_at } of the contact (see lib/purchases.js). Left out,
// the contact counts as someone with no orders.
export function matchesRules(tagsIn, fieldsIn, rules, stats) {
  const tags = Array.isArray(tagsIn) ? tagsIn : [];
  for (const t of rules.tags || []) if (!tags.includes(t)) return false;
  const raw = parseJson(fieldsIn, {});
  const fields = raw && typeof raw === "object" ? raw : {};
  for (const f of rules.fields || []) {
    const key = String(f.key).trim().toLowerCase();
    const hit = Object.keys(fields).find((k) => k.trim().toLowerCase() === key);
    if (hit === undefined) return false;
    if (String(fields[hit]).trim().toLowerCase() !== String(f.value).trim().toLowerCase()) return false;
  }
  const p = rules.purchase;
  if (p) {
    const s = stats || NO_ORDERS;
    const n = Number(s.order_count) || 0;
    if (p.bought === "yes" && n === 0) return false;
    if (p.bought === "no" && n > 0) return false;
    if (p.spent_over != null && !((Number(s.total_spent) || 0) > p.spent_over)) return false;
    if (p.last_before) {
      if (n === 0 || !s.last_order_at) return false;
      if (!(new Date(s.last_order_at).getTime() < new Date(p.last_before + "T00:00:00+02:00").getTime())) return false;
    }
  }
  return true;
}
