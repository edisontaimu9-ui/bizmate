// Small text and WhatsApp message helpers shared by the product menu (browse.js) and ordering in chat
// (orderChat.js). Pure.

export function clip(s, n) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 3).trimEnd() + "..." : t;
}

// For the body text of a WhatsApp message: keeps line breaks (so a cart or an order summary stays one
// line per item), trims each line, allows one blank line between parts, and cuts at n characters.
export function clipBody(s, n) {
  const lines = String(s ?? "").replace(/\r/g, "").split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim());
  const kept = [];
  for (const l of lines) {
    if (l === "" && (kept.length === 0 || kept[kept.length - 1] === "")) continue;
    kept.push(l);
  }
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  const t = kept.join("\n");
  return t.length > n ? t.slice(0, n - 3).trimEnd() + "..." : t;
}

export function money(price, currency) {
  const n = Number(price);
  if (price == null || !Number.isFinite(n) || n <= 0) return "";
  const s = (Math.round(n * 100) / 100).toString();
  const [i, d] = s.split(".");
  return `${String(currency || "MWK").toUpperCase()} ${i.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${d ? "." + d : ""}`;
}

// A WhatsApp list message (up to 10 rows). Row ids are "bz:<value>"; lib/inboundText.js turns a tap on
// one back into <value>, so a long name cut to 24 characters in a row never matters.
export function listInteractive(body, button, rows, section) {
  return {
    type: "list",
    body: { text: clipBody(body, 1000) },
    action: {
      button: clip(button, 20),
      sections: [{ title: clip(section || "Options", 24), rows: rows.map((r) => {
        const row = { id: `bz:${r.id}`, title: clip(r.title, 24) };
        if (r.description) row.description = clip(r.description, 72);
        return row;
      }) }],
    },
  };
}

// WhatsApp reply buttons (up to 3).
export function buttonsInteractive(body, buttons) {
  return {
    type: "button",
    body: { text: clipBody(body, 1000) },
    action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: `bz:${b.id}`, title: clip(b.title, 20) } })) },
  };
}
