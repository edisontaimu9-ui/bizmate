import { query } from "./db.js";
import { HttpError, json } from "./http.js";
import { requireApiKey } from "./apiKeys.js";
import { logApiCall } from "./apiLog.js";

// I2: shared pieces of the public API v1. Every answer is { data } (lists add next_cursor) or
// { error, code }. Reads need the read scope, writes need the write scope and an Idempotency-Key.
const NO_STORE = { "Cache-Control": "no-store" };
const CODES = { 400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "too_large", 422: "invalid", 429: "rate_limited", 502: "send_failed", 503: "unavailable" };
const MAX_BODY = 65536;
const IDEM_RE = /^[A-Za-z0-9_.:-]{8,64}$/;
const STALE_CLAIM = "2 minutes";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An HttpError that also carries a machine readable code.
export function apiErr(message, status = 400, code) {
  const e = new HttpError(message, status);
  if (code) e.code = code;
  return e;
}

export function fail(err) {
  if (err instanceof HttpError) {
    return json({ error: err.message, code: err.code || CODES[err.status] || "error" }, err.status, NO_STORE);
  }
  console.error("api v1 error", err instanceof Error ? err.message : String(err));
  return json({ error: "Internal server error", code: "internal" }, 500, NO_STORE);
}

const sha256 = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");

// ---- cursor paging: opaque, signed by nothing (it only narrows the caller's own rows) ----
export function encodeCursor(obj) {
  return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeCursor(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  try {
    const s = String(raw).replace(/-/g, "+").replace(/_/g, "/");
    const o = JSON.parse(atob(s + "=".repeat((4 - (s.length % 4)) % 4)));
    if (o && typeof o === "object" && !Array.isArray(o)) return o;
  } catch { /* falls through */ }
  throw apiErr("The cursor is not valid. Use next_cursor from the previous page as it was given.", 400, "bad_cursor");
}
export function pageLimit(url) {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw === "") return 50;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw apiErr("limit must be a whole number from 1 to 100", 422);
  return n;
}
export const listBody = (rows, limit, cursorOf, view) => {
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  return { data: page.map(view), next_cursor: more ? encodeCursor(cursorOf(page[page.length - 1])) : null };
};

// ---- small validators ----
export function oneOf(v, list, what) {
  if (!list.includes(v)) throw apiErr(`${what} must be one of: ${list.join(", ")}`, 422);
  return v;
}
export function uuidParam(v, what = "id") {
  if (!UUID_RE.test(String(v))) throw apiErr(`${what} is not a valid id`, 404, "not_found");
  return String(v).toLowerCase();
}
export function clip(v, max) {
  return String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
}
export function rejectUnknown(body, allowed) {
  const bad = Object.keys(body).filter((k) => !allowed.includes(k));
  if (bad.length) throw apiErr(`Unknown field: ${bad.slice(0, 3).join(", ")}. Allowed: ${allowed.join(", ")}`, 422);
}

// ---- reads: key check, then the handler ----
export function reader(fn) {
  return async (request, env, params) => {
    const t0 = Date.now();
    let k = null;
    let res;
    try {
      k = await requireApiKey(request, env, "read");
      const out = await fn({ request, env, params, k, url: new URL(request.url) });
      res = json(out, 200, NO_STORE);
    } catch (err) { res = fail(err); }
    await logApiCall(env, k, request, res.status, t0); // only calls that passed the key check are logged
    return res;
  };
}

// ---- writes: key check with write scope, JSON body, Idempotency-Key claim, replay ----
// fn returns { status, body } and may throw apiErr. Only 2xx answers are stored for replay; a failed
// attempt gives the key back so the caller can retry it. A claim with no answer after 2 minutes
// (a crashed worker) can be taken over.
export function writer(fn) {
  return async (request, env, params) => {
    const t0 = Date.now();
    let k = null;
    const res = await run(request, env, params, (key) => { k = key; });
    await logApiCall(env, k, request, res.status, t0);
    return res;
  };
  async function run(request, env, params, setKey) {
    let claimed = null;
    try {
      const k = await requireApiKey(request, env, "write");
      setKey(k);
      const idem = request.headers.get("Idempotency-Key") || "";
      if (!IDEM_RE.test(idem)) throw apiErr("Send an Idempotency-Key header of 8 to 64 characters (letters, digits and _ . : -). Use a new random value for each new change and the same value when you retry.", 400, "idempotency_key_required");
      const raw = await request.text();
      if (raw.length > MAX_BODY) throw apiErr("The request body is too large", 413);
      let body = {};
      if (raw.trim()) {
        try { body = JSON.parse(raw); } catch { throw apiErr("The body is not valid JSON", 400, "bad_json"); }
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw apiErr("The body must be a JSON object", 400, "bad_json");
      if (k.sandbox) {
        // I11b: a test key. The call is read and checked for the headers and body shape above, then dropped: nothing is changed or sent.
        return json({ data: { sandbox: true, dropped: true, message: "This is a test key. Your request was received and dropped: nothing was changed or sent." } }, 200, { ...NO_STORE, "X-BizMate-Sandbox": "true" });
      }
      const url = new URL(request.url);
      const hash = await sha256(request.method + " " + url.pathname + " " + JSON.stringify(body));

      if (Math.random() < 0.1) await query(env, "delete from api_idempotency where key_id = $1::uuid and created_at < now() - interval '24 hours'", [k.keyId]).catch(() => {});
      const claim = () => query(env, "insert into api_idempotency (key_id, business_id, idem_key, request_hash) values ($1::uuid, $2::uuid, $3, $4) on conflict do nothing returning idem_key", [k.keyId, k.businessId, idem, hash]);
      let got;
      try { got = await claim(); } catch (e) {
        console.error("api idempotency claim failed", e instanceof Error ? e.message : String(e));
        throw apiErr("Writes are not available yet on this server", 503, "unavailable"); // before db/i2.sql
      }
      if (!got[0]) {
        const [row] = await query(env, "select request_hash, status, response from api_idempotency where key_id = $1::uuid and idem_key = $2", [k.keyId, idem]);
        if (row && row.request_hash !== hash) throw apiErr("This Idempotency-Key was already used for a different request. Use a new key for a new change.", 422, "idempotency_mismatch");
        if (row && row.status) return json(row.response, row.status, { ...NO_STORE, "Idempotent-Replayed": "true" });
        await query(env, `delete from api_idempotency where key_id = $1::uuid and idem_key = $2 and status is null and created_at < now() - interval '${STALE_CLAIM}'`, [k.keyId, idem]);
        got = await claim();
        if (!got[0]) throw apiErr("A request with this Idempotency-Key is still running. Wait a few seconds and retry with the same key.", 409, "in_progress");
      }
      claimed = { keyId: k.keyId, idem };

      const out = await fn({ request, env, params, k, body, url });
      claimed = null; // the change is made: from here on an error must not release the key
      await query(env, "update api_idempotency set status = $3::int, response = $4::jsonb where key_id = $1::uuid and idem_key = $2", [k.keyId, idem, out.status, out.body])
        .catch((e) => console.error("idempotency answer not stored", e instanceof Error ? e.message : String(e)));
      return json(out.body, out.status, NO_STORE);
    } catch (err) {
      if (claimed) await query(env, "delete from api_idempotency where key_id = $1::uuid and idem_key = $2 and status is null", [claimed.keyId, claimed.idem]).catch(() => {});
      return fail(err);
    }
  }
}
