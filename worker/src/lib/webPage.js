import { HttpError } from "./http.js";

const MAX_BYTES = 1_500_000;
const FETCH_MS = 8000;

// Pure: only public https/http hostnames. No IP addresses, localhost or
// single-label names (internal hosts).
export function parsePublicUrl(input) {
  let u;
  try {
    u = new URL(String(input || "").trim());
  } catch {
    throw new HttpError("Enter a full web address, like https://example.com/about", 422);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new HttpError("Only http and https addresses work", 422);
  if (u.username || u.password) throw new HttpError("The address cannot contain a login", 422);
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) {
    throw new HttpError("That address is not a public website", 422);
  }
  return u;
}

// Pure: page HTML to readable text.
export function htmlToText(html) {
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "").replace(/\s+/g, " ").trim();
  let t = String(html)
    .replace(/<(head|script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
  t = t.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => entities[m]);
  t = t.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n");
  return { title: decodeTitle(title), text: t };
}
const decodeTitle = (t) => t.replace(/&amp;/g, "&").slice(0, 120);

async function readCapped(res) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      try { await reader.cancel(); } catch { /* ignore */ }
      break;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.byteLength; }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}

export async function fetchPage(urlString) {
  const url = parsePublicUrl(urlString);
  let res;
  try {
    res = await fetch(url.toString(), {
      headers: { "User-Agent": "BizMateBot/1.0 (+https://trybizmate.online)", Accept: "text/html,text/plain" },
      signal: AbortSignal.timeout(FETCH_MS),
      redirect: "follow",
    });
  } catch {
    throw new HttpError("Could not open that page. Check the address and try again.", 502);
  }
  if (!res.ok) throw new HttpError(`That page answered with an error (${res.status}).`, 502);
  const type = String(res.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("text/html") && !type.includes("text/plain")) {
    throw new HttpError("That address is not a web page (PDFs and files are not supported here).", 422);
  }
  const body = await readCapped(res);
  return { url: url.toString(), ...(type.includes("text/plain") ? { title: "", text: body.trim() } : htmlToText(body)) };
}
