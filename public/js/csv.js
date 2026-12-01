// Small CSV reader for contact imports. Handles quoted fields, doubled quotes,
// newlines inside quotes, a BOM, and comma, semicolon or tab separators.
export function parseCsv(text) {
  const s = String(text ?? "").replace(/^﻿/, "");
  const firstLine = s.split(/\r?\n/, 1)[0] || "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuote = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuote = !inQuote;
    else if (!inQuote && ch in counts) counts[ch]++;
  }
  const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];

  const rows = [];
  let row = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += c;
    } else if (c === '"') {
      inQ = true;
    } else if (c === delim) {
      row.push(cur);
      cur = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

const PHONE = ["phone", "phonenumber", "number", "whatsapp", "whatsappnumber", "mobile", "mobilenumber", "cell", "cellphone", "tel", "telephone", "contact", "contactnumber"];
const NAME = ["name", "fullname", "customer", "customername", "contactname"];
const TAGS = ["tags", "tag", "labels", "label"];

const normHeader = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Returns column indexes (-1 when not found).
export function detectColumns(headers) {
  const norm = headers.map(normHeader);
  const find = (list) => norm.findIndex((h) => list.includes(h));
  return { phone: find(PHONE), name: find(NAME), tags: find(TAGS), first: norm.indexOf("firstname"), last: norm.indexOf("lastname") };
}

// Turns data rows into the objects the import route expects. Columns that are
// not phone, name or tags become custom fields, keyed by their header.
export function buildRows(dataRows, headers, cols) {
  const used = new Set([cols.phone, cols.name, cols.tags, cols.first, cols.last]);
  return dataRows.map((r) => {
    const cell = (i) => (i >= 0 && i < r.length ? String(r[i]).trim() : "");
    let name = cell(cols.name);
    if (!name) name = [cell(cols.first), cell(cols.last)].filter(Boolean).join(" ");
    const customFields = {};
    headers.forEach((h, i) => {
      const key = String(h).trim();
      if (!used.has(i) && key && cell(i)) customFields[key] = cell(i);
    });
    return {
      whatsappNumber: cell(cols.phone),
      name,
      tags: cell(cols.tags).split(/[;|,]/).map((t) => t.trim()).filter(Boolean),
      customFields,
    };
  });
}
