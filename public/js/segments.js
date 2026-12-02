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

export function countOptedIn(contacts, seg) {
  return contacts.filter((c) => c.opt_in_status === "opted_in" && matchesSegment(c, seg)).length;
}

export function describeRules(rules) {
  const parts = [];
  if (rules.tags && rules.tags.length) parts.push("tags: " + rules.tags.join(" + "));
  for (const f of rules.fields || []) parts.push(`${f.key} = ${f.value}`);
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
