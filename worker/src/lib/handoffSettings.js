import { query } from "./db.js";
import { HttpError } from "./http.js";
import { stepInMinutes, autoReturnMinutes } from "./humanState.js";

// H5: per business, when the assistant steps in on a chat nobody answers and when a quiet chat goes back to
// the assistant. One row per business in handoff_settings; no row = the Worker variables (or 5 and 30).
export const STEP_IN_RANGE = [1, 120];
export const AUTO_RETURN_RANGE = [5, 1440];

export function defaultHandoff(env) {
  const back = autoReturnMinutes(env);
  return { step_in_enabled: true, step_in_minutes: stepInMinutes(env), auto_return_enabled: back > 0, auto_return_minutes: back > 0 ? back : 30 };
}

const isTrue = (v) => v === true || v === "true" || v === "t";

function fromRow(r) {
  return {
    step_in_enabled: isTrue(r.step_in_enabled),
    step_in_minutes: Number(r.step_in_minutes),
    auto_return_enabled: isTrue(r.auto_return_enabled),
    auto_return_minutes: Number(r.auto_return_minutes),
  };
}

export async function getHandoffSettings(env, businessId) {
  const rows = await query(
    env,
    "select step_in_enabled, step_in_minutes, auto_return_enabled, auto_return_minutes from handoff_settings where business_id = $1",
    [businessId]
  );
  return rows.length ? fromRow(rows[0]) : defaultHandoff(env);
}

function minutesOf(raw, [lo, hi], label) {
  const n = typeof raw === "number" ? raw : /^\d{1,4}$/.test(String(raw ?? "").trim()) ? Number(String(raw).trim()) : NaN;
  if (!Number.isInteger(n) || n < lo || n > hi) throw new HttpError(`${label} must be a whole number from ${lo} to ${hi}`, 422);
  return n;
}

// Merges the change into the current settings and checks the result.
export function cleanHandoffSettings(input, current) {
  const body = input && typeof input === "object" ? input : {};
  const out = { ...current };
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  for (const k of ["step_in_enabled", "auto_return_enabled"]) {
    if (has(k)) {
      if (typeof body[k] !== "boolean") throw new HttpError(`${k} must be true or false`, 422);
      out[k] = body[k];
    }
  }
  if (has("step_in_minutes")) out.step_in_minutes = minutesOf(body.step_in_minutes, STEP_IN_RANGE, "Minutes before the assistant steps in");
  if (has("auto_return_minutes")) out.auto_return_minutes = minutesOf(body.auto_return_minutes, AUTO_RETURN_RANGE, "Minutes of quiet before a chat goes back");
  // A chat handed back before the assistant would ever step in makes the step-in pointless.
  if (out.step_in_enabled && out.auto_return_enabled && out.auto_return_minutes <= out.step_in_minutes) {
    throw new HttpError("Handing a quiet chat back must be later than stepping in. Make the quiet time longer, or turn one of them off.", 422);
  }
  return out;
}

export async function saveHandoffSettings(env, businessId, actorUid, input) {
  const current = await getHandoffSettings(env, businessId);
  const next = cleanHandoffSettings(input, current);
  const rows = await query(
    env,
    `insert into handoff_settings (business_id, step_in_enabled, step_in_minutes, auto_return_enabled, auto_return_minutes, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, $6, now())
     on conflict (business_id) do update
       set step_in_enabled = excluded.step_in_enabled, step_in_minutes = excluded.step_in_minutes,
           auto_return_enabled = excluded.auto_return_enabled, auto_return_minutes = excluded.auto_return_minutes,
           updated_by = excluded.updated_by, updated_at = now()
     returning step_in_enabled, step_in_minutes, auto_return_enabled, auto_return_minutes`,
    [businessId, next.step_in_enabled, next.step_in_minutes, next.auto_return_enabled, next.auto_return_minutes, String(actorUid)]
  );
  return fromRow(rows[0]);
}
