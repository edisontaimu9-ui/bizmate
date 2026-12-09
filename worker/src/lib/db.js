// Neon (Postgres over HTTP) client. Same filename and function names as the
// old REST client so no route has to change. Uses plain fetch — no driver,
// no bundler. Needs the DATABASE_URL secret (Neon connection string).
// TODO later: rename this file to db.js and update the imports.

const IDENT = /^[a-z_][a-z0-9_]*$/i;

function ident(name) {
  if (!IDENT.test(name)) throw new Error(`Invalid identifier: ${name}`);
  return `"${name}"`;
}

function endpoint(env) {
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const m = env.DATABASE_URL.match(/@([^/?@]+)/);
  if (!m) throw new Error("DATABASE_URL is malformed");
  return `https://${m[1]}/sql`;
}

function pgArray(arr) {
  const items = arr.map((v) =>
    v === null ? "NULL" : `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
  );
  return `{${items.join(",")}}`;
}

// Neon's HTTP API takes strings/null as params; Postgres casts them to the column type.
function param(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return pgArray(v); // text[] columns (e.g. payment_methods)
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") return JSON.stringify(v); // jsonb columns
  return String(v);
}

function parsePgArray(s) {
  const out = [];
  let cur = "", inQ = false, wasQ = false;
  const push = () => { out.push(!wasQ && cur === "NULL" ? null : cur); cur = ""; wasQ = false; };
  for (let i = 1; i < s.length - 1; i++) {
    const c = s[i];
    if (inQ) {
      if (c === "\\") cur += s[++i];
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') { inQ = true; wasQ = true; }
    else if (c === ",") push();
    else cur += c;
  }
  if (s.length > 2) push();
  return out;
}

export async function query(env, text, params = []) {
  const res = await fetch(endpoint(env), {
    method: "POST",
    headers: {
      "Neon-Connection-String": env.DATABASE_URL,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query: text, params: params.map(param) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Database query failed: ${res.status} ${body.message || JSON.stringify(body)}`);
  }
  // Match what the old PostgREST client returned: numbers as numbers, jsonb as objects, text[] as arrays.
  const fix = {};
  for (const f of body.fields || []) {
    if (f.dataTypeID === 1700 || f.dataTypeID === 20) fix[f.name] = Number; // numeric, int8
    else if (f.dataTypeID === 3802 || f.dataTypeID === 114) fix[f.name] = JSON.parse; // jsonb, json
    else if (f.dataTypeID === 1009) fix[f.name] = parsePgArray; // text[]
    else if (f.dataTypeID === 1005 || f.dataTypeID === 1007 || f.dataTypeID === 1016) fix[f.name] = (s) => parsePgArray(s).map(Number); // smallint[], integer[], bigint[] (F7 remind_hours)
  }
  return (body.rows || []).map((row) => {
    for (const [col, fn] of Object.entries(fix)) {
      if (typeof row[col] === "string") row[col] = fn(row[col]);
    }
    return row;
  });
}

function where(filters, start = 1, requireFilter = false) {
  const keys = Object.keys(filters || {});
  if (requireFilter && !keys.length) throw new Error("Refusing to run without a filter");
  for (const k of keys) {
    if (filters[k] === undefined || filters[k] === null) {
      throw new Error(`Filter "${k}" is null/undefined`);
    }
  }
  return {
    sql: keys.length ? ` WHERE ${keys.map((k, i) => `${ident(k)} = $${start + i}`).join(" AND ")}` : "",
    values: keys.map((k) => filters[k]),
  };
}

// Accepts the old PostgREST style: "created_at.desc" or "a.asc,b.desc".
function orderBy(order) {
  if (!order) return "";
  const parts = order.split(",").map((p) => {
    const [col, dir = "asc"] = p.trim().split(".");
    const d = dir.toLowerCase();
    if (d !== "asc" && d !== "desc") throw new Error(`Invalid order: ${order}`);
    return `${ident(col)} ${d.toUpperCase()}`;
  });
  return ` ORDER BY ${parts.join(", ")}`;
}

export async function selectOne(env, table, filters) {
  const w = where(filters, 1, true);
  const rows = await query(env, `SELECT * FROM ${ident(table)}${w.sql} LIMIT 1`, w.values);
  return rows[0] || null;
}

export async function selectMany(env, table, filters = {}, { order, limit } = {}) {
  const w = where(filters);
  const n = limit ? Math.floor(Number(limit)) : 0;
  if (limit && !(n > 0)) throw new Error(`Invalid limit: ${limit}`);
  const lim = n ? ` LIMIT ${n}` : "";
  return query(env, `SELECT * FROM ${ident(table)}${w.sql}${orderBy(order)}${lim}`, w.values);
}

export async function insertOne(env, table, data) {
  const keys = Object.keys(data);
  const sql = keys.length
    ? `INSERT INTO ${ident(table)} (${keys.map(ident).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`
    : `INSERT INTO ${ident(table)} DEFAULT VALUES RETURNING *`;
  const rows = await query(env, sql, keys.map((k) => data[k]));
  return rows[0];
}

export async function updateOne(env, table, filters, data) {
  const keys = Object.keys(data);
  if (!keys.length) return selectOne(env, table, filters);
  const set = keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(", ");
  const w = where(filters, keys.length + 1, true);
  const rows = await query(
    env,
    `UPDATE ${ident(table)} SET ${set}${w.sql} RETURNING *`,
    [...keys.map((k) => data[k]), ...w.values]
  );
  return rows[0];
}

export async function deleteOne(env, table, filters) {
  const w = where(filters, 1, true);
  await query(env, `DELETE FROM ${ident(table)}${w.sql}`, w.values);
}
