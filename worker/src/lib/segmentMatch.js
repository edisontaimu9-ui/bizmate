// Server copy of public/js/segments.js matchesSegment: a contact matches when
// it has ALL the tags and every custom field equals its value (trimmed,
// case-insensitive). Keep the two in step.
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

export function parseRules(v) {
  const o = parseJson(v, {});
  const r = o && typeof o === "object" ? o : {};
  return { tags: Array.isArray(r.tags) ? r.tags : [], fields: Array.isArray(r.fields) ? r.fields : [] };
}

export function matchesRules(tagsIn, fieldsIn, rules) {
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
  return true;
}
