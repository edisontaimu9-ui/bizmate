// Shared segment helpers for the pages that pick contacts.
import { apiFetch } from "./api.js";

export async function fetchSegments() {
  try {
    const r = await apiFetch("/api/segments");
    return Array.isArray(r.segments) ? r.segments : [];
  } catch (err) {
    return [];
  }
}

// A contact matches when it has ALL the tags and every custom field equals its
// value (case-insensitive, trimmed).
export function matchesSegment(contact, seg) {
  const rules = (seg && seg.rules) || {};
  if (rules.purchase && !matchesPurchase(contact, rules.purchase)) return false;
  const tags = contact.tags || [];
  for (const t of rules.tags || []) if (!tags.includes(t)) return false;
  const fields = contact.custom_fields || {};
  for (const f of rules.fields || []) {
    const key = String(f.key).trim().toLowerCase();
    const hit = Object.keys(fields).find((k) => k.trim().toLowerCase() === key);
    if (hit === undefined) return false;
    if (String(fields[hit]).trim().toLowerCase() !== String(f.value).trim().toLowerCase()) return false;
  }
  return true;
}

// F6: purchase rules (same as the server, lib/segmentMatch.js). The contact carries order_count,
// total_spent and last_order_at when orders are on; without them it counts as someone with no orders.
//   bought: "yes" or "no", spent_over: more than this, last_before: "YYYY-MM-DD" (Malawi time)
export function matchesPurchase(contact, p) {
  const n = Number(contact.order_count) || 0;
  if (p.bought === "yes" && n === 0) return false;
  if (p.bought === "no" && n > 0) return false;
  if (p.spent_over != null && p.spent_over !== "" && !((Number(contact.total_spent) || 0) > Number(p.spent_over))) return false;
  if (p.last_before) {
    if (n === 0 || !contact.last_order_at) return false;
    if (!(new Date(contact.last_order_at).getTime() < new Date(p.last_before + "T00:00:00+02:00").getTime())) return false;
  }
  return true;
}

// True when the contact list carries purchase numbers (orders are on).
export function hasPurchaseData(contacts) {
  return contacts.some((c) => "order_count" in c);
}

export function countOptedIn(contacts, seg) {
  return contacts.filter((c) => c.opt_in_status === "opted_in" && matchesSegment(c, seg)).length;
}

export function describeRules(rules) {
  const parts = [];
  if (rules.tags && rules.tags.length) parts.push("tags: " + rules.tags.join(" + "));
  for (const f of rules.fields || []) parts.push(`${f.key} = ${f.value}`);
  const p = rules.purchase;
  if (p) {
    if (p.bought === "yes") parts.push("has bought");
    if (p.bought === "no") parts.push("never bought");
    if (p.spent_over != null && p.spent_over !== "") parts.push(`spent over ${p.spent_over}`);
    if (p.last_before) parts.push(`last order before ${p.last_before}`);
  }
  return parts.join("; ");
}

export function fillSegmentSelect(sel, segments, contacts) {
  const keep = sel.value;
  sel.innerHTML = "";
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "All contacts";
  sel.appendChild(all);
  for (const s of segments) {
    const o = document.createElement("option");
    o.value = s.id;
    o.textContent = `${s.name} (${countOptedIn(contacts, s)})`;
    sel.appendChild(o);
  }
  if (segments.some((s) => s.id === keep)) sel.value = keep;
}
