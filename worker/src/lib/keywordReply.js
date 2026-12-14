import { KEYWORD_HIT_SQL } from "./automationStats.js";
import { selectMany, query } from "./db.js";

// Lowercase, drop punctuation, collapse spaces. Keeps letters and digits of any
// language so "Bei?" matches "bei".
export function normalizeText(t) {
  return String(t ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Pure: pick the best enabled rule for a message, or null. Exact matches beat
// contains matches; then the longest matching keyword wins; then oldest rule.
export function matchKeywordRule(rules, text) {
  const msg = normalizeText(text);
  if (!msg) return null;
  const padded = ` ${msg} `;
  let best = null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    for (const raw of rule.keywords || []) {
      const kw = normalizeText(raw);
      if (!kw) continue;
      const hit = rule.match_type === "exact" ? msg === kw : padded.includes(` ${kw} `);
      if (!hit) continue;
      const score = (rule.match_type === "exact" ? 1000 : 0) + kw.length;
      if (!best || score > best.score) best = { rule, score };
    }
  }
  return best ? best.rule : null;
}

export async function findKeywordRule(env, businessId, text) {
  const rules = await selectMany(env, "keyword_rules", { business_id: businessId, enabled: true }, { order: "created_at.asc" });
  return matchKeywordRule(rules, text);
}

export async function countKeywordHit(env, ruleId) {
  try {
    // J10: the lifetime count and the kept daily count in one statement; before db/j10.sql has run, the plain count.
    try {
      await query(env, KEYWORD_HIT_SQL, [ruleId]);
    } catch {
      await query(env, "UPDATE keyword_rules SET hits = hits + 1 WHERE id = $1", [ruleId]);
    }
  } catch (err) {
    console.error("keyword hit count failed", err instanceof Error ? err.message : String(err));
  }
}
