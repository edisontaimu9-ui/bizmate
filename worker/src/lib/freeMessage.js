// Free-form WhatsApp messages (no template): standalone image, video and
// document, plus interactive reply buttons, list menus and a link button.
//
// Meta only delivers these inside the 24 hour customer service window, i.e.
// within 24 hours of the contact's last message to you. Outside it, only an
// approved template can be sent. This file holds the pure parts (validation,
// personalisation, payload shape) so they can be tested without a network.

import { HttpError } from "./http.js";

export const FREE_KINDS = ["image", "video", "document", "buttons", "list", "cta_url"];
export const WINDOW_MS = 24 * 60 * 60 * 1000;

// Shown in Recent sends and Analytics. The parentheses and space cannot occur
// in a real template name (those are [a-z0-9_]), so the two never collide.
export const FREE_LABELS = {
  image: "(free) image",
  video: "(free) video",
  document: "(free) document",
  buttons: "(free) reply buttons",
  list: "(free) list",
  cta_url: "(free) link button",
};

const LIMITS = {
  caption: 1024,
  bodyButtons: 1024,
  bodyList: 4096,
  bodyCta: 1024,
  header: 60,
  footer: 60,
  buttonTitle: 20,
  maxButtons: 3,
  listButton: 20,
  rowTitle: 24,
  rowDesc: 72,
  maxRows: 10,
  ctaLabel: 20,
  fallback: 60,
  filename: 100,
  url: 2000,
};

function text(v, max) {
  return String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
}

function oneLine(v, max) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function publicHttps(raw, what) {
  const s = String(raw ?? "").trim();
  if (!s) throw new HttpError(`${what}: add a link or upload a file`, 422);
  if (s.length > LIMITS.url) throw new HttpError(`${what}: the link is too long`, 422);
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new HttpError(`${what}: the link is not a valid URL`, 422);
  }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) {
    throw new HttpError(`${what}: the link must be a public https link`, 422);
  }
  return u;
}

// {{name}} and {{field:city}} inside the text. Empty values use the fallback.
// Returns null when something is empty and there is no fallback to use.
export function personalise(input, customer, fallback) {
  const fields = customFieldsOf(customer);
  let missing = false;
  const out = String(input ?? "").replace(/\{\{\s*(name|field\s*:\s*[^}]+?)\s*\}\}/gi, (m, what) => {
    let v = "";
    if (/^name$/i.test(what)) {
      v = oneLine(customer && customer.name, 120);
    } else {
      const key = what.replace(/^field\s*:\s*/i, "").trim().toLowerCase();
      const hit = Object.keys(fields).find((k) => k.trim().toLowerCase() === key);
      v = hit === undefined ? "" : oneLine(fields[hit], 200);
    }
    if (!v) v = fallback;
    if (!v) missing = true;
    return v;
  });
  return missing ? null : out;
}

export function customFieldsOf(customer) {
  let cf = customer && customer.custom_fields;
  if (typeof cf === "string") {
    try {
      cf = JSON.parse(cf);
    } catch {
      cf = null;
    }
  }
  return cf && typeof cf === "object" ? cf : {};
}

// Validates what the browser sent. Nothing here depends on the contact.
export function parseFreeMessage(body) {
  const b = body && typeof body === "object" ? body : {};
  const kind = String(b.kind || "");
  if (!FREE_KINDS.includes(kind)) throw new HttpError("Choose a message type", 422);
  const spec = { kind, fallback: oneLine(b.fallback, LIMITS.fallback) };

  if (kind === "image" || kind === "video" || kind === "document") {
    const u = publicHttps(b.mediaUrl, `The ${kind}`);
    spec.mediaUrl = u.href;
    spec.caption = text(b.text, LIMITS.caption);
    if (kind === "document") {
      const last = decodeURIComponent(u.pathname.split("/").pop() || "").replace(/^[0-9a-f-]{36}-/i, "");
      spec.filename = String(b.filename || last || "document.pdf")
        .replace(/[^a-zA-Z0-9._ -]/g, "_")
        .slice(0, LIMITS.filename);
    }
    return spec;
  }

  const maxBody = kind === "list" ? LIMITS.bodyList : LIMITS.bodyButtons;
  spec.body = text(b.text, maxBody);
  if (!spec.body) throw new HttpError("Write the message text", 422);
  spec.header = oneLine(b.header, LIMITS.header);
  spec.footer = oneLine(b.footer, LIMITS.footer);

  if (kind === "buttons") {
    const raw = Array.isArray(b.buttons) ? b.buttons : [];
    const titles = [];
    for (const t of raw) {
      const title = oneLine(t, LIMITS.buttonTitle);
      if (title && !titles.some((x) => x.toLowerCase() === title.toLowerCase())) titles.push(title);
    }
    if (titles.length < 1) throw new HttpError("Add at least one reply button", 422);
    if (titles.length > LIMITS.maxButtons) throw new HttpError(`At most ${LIMITS.maxButtons} reply buttons`, 422);
    spec.buttons = titles;
  } else if (kind === "list") {
    const button = oneLine(b.listButton, LIMITS.listButton);
    if (!button) throw new HttpError("Write the text of the button that opens the list", 422);
    const rows = [];
    for (const r of Array.isArray(b.rows) ? b.rows : []) {
      const title = oneLine(r && r.title, LIMITS.rowTitle);
      if (!title) continue;
      if (rows.some((x) => x.title.toLowerCase() === title.toLowerCase())) continue;
      rows.push({ title, description: oneLine(r && r.description, LIMITS.rowDesc) });
    }
    if (rows.length < 1) throw new HttpError("Add at least one list item", 422);
    if (rows.length > LIMITS.maxRows) throw new HttpError(`At most ${LIMITS.maxRows} list items`, 422);
    spec.listButton = button;
    spec.rows = rows;
  } else {
    const label = oneLine(b.ctaLabel, LIMITS.ctaLabel);
    if (!label) throw new HttpError("Write the link button text", 422);
    spec.ctaLabel = label;
    spec.ctaUrl = publicHttps(b.ctaUrl, "The link button").href;
  }
  return spec;
}

// Builds the Meta request body for one contact. Returns { error } when a
// {{field:...}} has no value and no fallback was given (that contact is skipped).
export function buildFreeBody(spec, customer, to) {
  const fb = spec.fallback;
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };

  if (spec.kind === "image" || spec.kind === "video" || spec.kind === "document") {
    const media = { link: spec.mediaUrl };
    if (spec.caption) {
      const cap = personalise(spec.caption, customer, fb);
      if (cap === null) return { error: "No value for a {{field}} in the caption and no fallback" };
      if (cap) media.caption = cap.slice(0, LIMITS.caption);
    }
    if (spec.kind === "document" && spec.filename) media.filename = spec.filename;
    return { body: { ...base, type: spec.kind, [spec.kind]: media } };
  }

  const maxBody = spec.kind === "list" ? LIMITS.bodyList : LIMITS.bodyButtons;
  const body = personalise(spec.body, customer, fb);
  if (body === null) return { error: "No value for a {{field}} in the text and no fallback" };
  const interactive = { type: spec.kind, body: { text: body.slice(0, maxBody) } };
  if (spec.header) {
    const h = personalise(spec.header, customer, fb);
    if (h === null) return { error: "No value for a {{field}} in the header and no fallback" };
    if (h) interactive.header = { type: "text", text: h.slice(0, LIMITS.header) };
  }
  if (spec.footer) {
    const f = personalise(spec.footer, customer, fb);
    if (f === null) return { error: "No value for a {{field}} in the footer and no fallback" };
    if (f) interactive.footer = { text: f.slice(0, LIMITS.footer) };
  }

  if (spec.kind === "buttons") {
    interactive.action = {
      buttons: spec.buttons.map((title, i) => ({ type: "reply", reply: { id: `b${i + 1}`, title } })),
    };
  } else if (spec.kind === "list") {
    interactive.action = {
      button: spec.listButton,
      sections: [
        {
          title: "Options",
          rows: spec.rows.map((r, i) => {
            const row = { id: `r${i + 1}`, title: r.title };
            if (r.description) row.description = r.description;
            return row;
          }),
        },
      ],
    };
  } else {
    interactive.action = { name: "cta_url", parameters: { display_text: spec.ctaLabel, url: spec.ctaUrl } };
  }
  return { body: { ...base, type: "interactive", interactive } };
}

// Inside the 24 hour window? lastMessageAt is the contact's last inbound message.
export function windowState(lastMessageAt, now = Date.now()) {
  const t = lastMessageAt ? new Date(lastMessageAt).getTime() : NaN;
  if (!Number.isFinite(t)) return { open: false, detail: "This contact has never messaged you, so the 24 hour window is closed. Use a template." };
  const age = now - t;
  if (age > WINDOW_MS) {
    const hours = Math.floor(age / 3600000);
    return { open: false, detail: `Outside the 24 hour window (last message from this contact was ${hours} hours ago). Use a template.` };
  }
  return { open: true, detail: "" };
}
