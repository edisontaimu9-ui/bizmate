// Minimal .xlsx reader for contact imports. No library: an .xlsx file is a zip
// of XML files, unzipped with the browser's built-in DecompressionStream.
// Reads the first visible sheet only and returns rows of strings, like parseCsv.
// The returned array also has a `numeric` property: for every cell, true when
// Excel stored it as a plain number (used to restore lost leading zeros).
// Not supported: old .xls and .xlsb, password-protected files.

const MAX_ENTRY_BYTES = 30 * 1024 * 1024;
const MAX_ROWS = 20000;
const MAX_COLS = 256;

const NOT_XLSX = "That does not look like a valid .xlsx file. Save it as .xlsx or CSV and try again.";
const DAMAGED = "Could not read that Excel file. It may be damaged. Save it again as .xlsx or CSV.";

class XlsxError extends Error {}

const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);

function readZipDirectory(buf) {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  if (bytes.length < 22) throw new XlsxError(NOT_XLSX);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new XlsxError("This looks like an old (.xls) or password-protected Excel file. Save it as .xlsx without a password, or as CSV.");
  }
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(view, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new XlsxError(NOT_XLSX);
  const count = u16(view, eocd + 10);
  let p = u32(view, eocd + 16);
  const dec = new TextDecoder();
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || u32(view, p) !== 0x02014b50) throw new XlsxError(NOT_XLSX);
    const nameLen = u16(view, p + 28);
    const extraLen = u16(view, p + 30);
    const commentLen = u16(view, p + 32);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, {
      flags: u16(view, p + 8),
      method: u16(view, p + 10),
      csize: u32(view, p + 20),
      usize: u32(view, p + 24),
      offset: u32(view, p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { bytes, view, entries };
}

async function inflateRaw(raw, cap) {
  if (typeof DecompressionStream === "undefined") {
    throw new XlsxError("This browser cannot read Excel files. Update the browser, or save the file as CSV.");
  }
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel();
      throw new XlsxError("That Excel file is too large inside. Save a smaller file, or use CSV.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// Returns the entry's text, or null when `optional` and the entry is missing.
async function readEntry(zip, name, optional) {
  const e = zip.entries.get(name);
  if (!e) {
    if (optional) return null;
    throw new XlsxError(NOT_XLSX);
  }
  if (e.flags & 1) throw new XlsxError("That Excel file is password-protected. Remove the password, or save it as CSV.");
  if (e.csize === 0xffffffff || e.usize === 0xffffffff) throw new XlsxError("That Excel file is too large. Save a smaller file, or use CSV.");
  if (e.usize > MAX_ENTRY_BYTES) throw new XlsxError("That Excel file is too large inside. Save a smaller file, or use CSV.");
  const { bytes, view } = zip;
  const lo = e.offset;
  if (lo + 30 > bytes.length || u32(view, lo) !== 0x04034b50) throw new XlsxError(NOT_XLSX);
  const start = lo + 30 + u16(view, lo + 26) + u16(view, lo + 28);
  if (start + e.csize > bytes.length) throw new XlsxError(NOT_XLSX);
  const raw = bytes.subarray(start, start + e.csize);
  let out;
  if (e.method === 0) out = raw;
  else if (e.method === 8) out = await inflateRaw(raw, MAX_ENTRY_BYTES);
  else throw new XlsxError(NOT_XLSX);
  return new TextDecoder("utf-8").decode(out);
}

function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new XlsxError(DAMAGED);
  return doc;
}

const all = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));

function attrLocal(el, local) {
  for (const a of Array.from(el.attributes)) if (a.localName === local) return a.value;
  return null;
}

// Text of a shared or inline string. Skips phonetic (furigana) runs.
function textOf(el) {
  let out = "";
  for (const ch of Array.from(el.children)) {
    if (ch.localName === "t") out += ch.textContent;
    else if (ch.localName === "r") {
      for (const t of Array.from(ch.children)) if (t.localName === "t") out += t.textContent;
    }
  }
  return out;
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(id, code) {
  if (code === undefined || code === null) return BUILTIN_DATE.has(Number(id));
  const c = code
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\\./g, "")
    .replace(/_./g, "")
    .replace(/\*./g, "")
    .split(";")[0];
  return /[dmyhs]/i.test(c);
}

// Indexes (into cellXfs) of cell styles that format a number as a date or time.
function dateStyles(stylesText) {
  const set = new Set();
  if (!stylesText) return set;
  const doc = parseXml(stylesText);
  const custom = new Map();
  for (const f of all(doc, "numFmt")) custom.set(f.getAttribute("numFmtId"), f.getAttribute("formatCode") || "");
  const xfs = all(doc, "cellXfs")[0];
  if (!xfs) return set;
  let i = 0;
  for (const xf of Array.from(xfs.children)) {
    if (xf.localName !== "xf") continue;
    const id = xf.getAttribute("numFmtId") || "0";
    if (isDateFormat(id, custom.get(id))) set.add(i);
    i++;
  }
  return set;
}

const pad = (n) => String(n).padStart(2, "0");

function excelDate(serial, is1904) {
  if (!Number.isFinite(serial) || serial < 0) return String(serial);
  const epoch = is1904 ? Date.UTC(1904, 0, 1) : serial >= 61 ? Date.UTC(1899, 11, 30) : Date.UTC(1899, 11, 31);
  const secs = Math.round(serial * 86400);
  const d = new Date(epoch + secs * 1000);
  const tod = ((secs % 86400) + 86400) % 86400;
  const hh = Math.floor(tod / 3600);
  const mm = Math.floor((tod % 3600) / 60);
  const ss = tod % 60;
  const time = `${pad(hh)}:${pad(mm)}${ss ? ":" + pad(ss) : ""}`;
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (Math.floor(serial) === 0) return time;
  return tod ? `${date} ${time}` : date;
}

// 2.65881752084E11 -> 265881752084
function plainNumber(v) {
  const s = v.trim();
  if (!/e/i.test(s)) return s;
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  if (Number.isInteger(n)) return Number.isSafeInteger(n) ? String(n) : BigInt(n).toString();
  return String(n);
}

function columnIndex(ref) {
  const m = /^([A-Z]+)/i.exec(ref || "");
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function cellValue(c, shared, dates, is1904) {
  const t = c.getAttribute("t") || "n";
  const vEl = Array.from(c.children).find((x) => x.localName === "v");
  const v = vEl ? vEl.textContent : "";
  if (t === "s") return { text: shared[Number(v)] ?? "", numeric: false };
  if (t === "inlineStr") {
    const is = Array.from(c.children).find((x) => x.localName === "is");
    return { text: is ? textOf(is) : "", numeric: false };
  }
  if (t === "str" || t === "d") return { text: v, numeric: false };
  if (t === "b") return { text: v === "1" ? "TRUE" : "FALSE", numeric: false };
  if (t === "e") return { text: "", numeric: false };
  if (v.trim() === "") return { text: "", numeric: false };
  const n = Number(v);
  if (Number.isFinite(n) && dates.has(Number(c.getAttribute("s") || 0))) return { text: excelDate(n, is1904), numeric: false };
  return { text: plainNumber(v), numeric: true };
}

export async function readXlsx(arrayBuffer) {
  try {
    const zip = readZipDirectory(arrayBuffer);

    const wb = parseXml(await readEntry(zip, "xl/workbook.xml"));
    const pr = all(wb, "workbookPr")[0];
    const is1904 = !!pr && ["1", "true"].includes(pr.getAttribute("date1904"));
    const sheets = all(wb, "sheet");
    const pick = sheets.find((s) => (s.getAttribute("state") || "visible") === "visible") || sheets[0];
    if (!pick) throw new XlsxError("That workbook has no sheets.");

    const rels = parseXml(await readEntry(zip, "xl/_rels/workbook.xml.rels"));
    const rid = attrLocal(pick, "id");
    const rel = all(rels, "Relationship").find((r) => r.getAttribute("Id") === rid);
    if (!rel) throw new XlsxError(NOT_XLSX);
    const target = rel.getAttribute("Target") || "";
    const sheetPath = target.startsWith("/") ? target.slice(1) : "xl/" + target;

    const ssText = await readEntry(zip, "xl/sharedStrings.xml", true);
    const shared = ssText ? all(parseXml(ssText), "si").map(textOf) : [];
    const dates = dateStyles(await readEntry(zip, "xl/styles.xml", true));

    const sheet = parseXml(await readEntry(zip, sheetPath));
    const byRow = new Map();
    let rowNo = -1;
    for (const row of all(sheet, "row")) {
      const rAttr = Number(row.getAttribute("r"));
      rowNo = Number.isFinite(rAttr) && rAttr > 0 ? rAttr - 1 : rowNo + 1;
      let colNo = -1;
      const texts = [];
      const nums = [];
      let any = false;
      for (const c of Array.from(row.children)) {
        if (c.localName !== "c") continue;
        const ci = columnIndex(c.getAttribute("r"));
        colNo = ci >= 0 ? ci : colNo + 1;
        if (colNo >= MAX_COLS) continue;
        const { text, numeric } = cellValue(c, shared, dates, is1904);
        if (text.trim() === "") continue;
        texts[colNo] = text;
        nums[colNo] = numeric;
        any = true;
      }
      if (!any) continue;
      byRow.set(rowNo, { texts, nums });
      if (byRow.size > MAX_ROWS) throw new XlsxError(`That sheet has more than ${MAX_ROWS} rows. Split it into smaller files.`);
    }

    const rows = [];
    const numeric = [];
    for (const key of Array.from(byRow.keys()).sort((a, b) => a - b)) {
      const { texts, nums } = byRow.get(key);
      const width = texts.length;
      const r = new Array(width);
      const f = new Array(width);
      for (let i = 0; i < width; i++) {
        r[i] = texts[i] === undefined ? "" : texts[i];
        f[i] = nums[i] === true;
      }
      rows.push(r);
      numeric.push(f);
    }
    rows.numeric = numeric;
    return rows;
  } catch (err) {
    if (err instanceof XlsxError) throw err;
    throw new XlsxError(DAMAGED);
  }
}
