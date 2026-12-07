import { query, selectOne } from "./db.js";
import { normalizeText, matchKeywordRule } from "./keywordReply.js";

// F2: product browsing in chat. A customer says "menu" and walks through categories and products
// by number. Same idea as the booking engine: plain numbered text that works on every channel (web
// and Telegram turn it into tap buttons, E6b), plus a WhatsApp list or buttons built from the same
// view. Deterministic code only: no AI model is involved, so nothing here can invent a product or a price.

export const PAGE_SIZE = 8; // 8 items + More + Back = the 10 rows a WhatsApp list allows
const SESSION_TTL_MS = 10 * 60 * 1000;
const NAME_MAX = 40;
const OTHER = "Other";
export const DEFAULT_BROWSE_KEYWORDS = ["menu", "catalogue", "catalog", "products", "shop", "price list"];

const HINT = "Reply with the number.";

function clip(s, n) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 3).trimEnd() + "..." : t;
}

export function money(price, currency) {
  const n = Number(price);
  if (price == null || !Number.isFinite(n) || n <= 0) return "";
  const s = (Math.round(n * 100) / 100).toString();
  const [i, d] = s.split(".");
  return `${String(currency || "MWK").toUpperCase()} ${i.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${d ? "." + d : ""}`;
}

export function soldOut(p) {
  return p.availability !== "available" || (p.stock_qty != null && Number(p.stock_qty) <= 0);
}

// Products grouped by category in the owner's order. No category goes under "Other".
// multi is false when everything sits in one group: then the customer goes straight to the products.
export function groupProducts(products) {
  const groups = [];
  const index = new Map();
  for (const p of products) {
    const name = String(p.category || "").trim() || OTHER;
    const key = name.toLowerCase();
    if (!index.has(key)) {
      index.set(key, groups.length);
      groups.push({ name: name.slice(0, 60), products: [] });
    }
    groups[index.get(key)].products.push(p);
  }
  return { groups, multi: groups.length > 1 };
}

// What the customer typed, as a number or one of the words we understand. Anything else is null.
export function parseInput(text) {
  const t = normalizeText(text);
  if (!t) return null;
  if (/^\d{1,2}$/.test(t)) return { kind: "number", n: Number(t) };
  if (t === "menu" || t === "main menu" || t === "start over") return { kind: "word", word: "menu" };
  if (t === "back" || t === "go back") return { kind: "word", word: "back" };
  if (t === "more" || t === "next" || t === "more products") return { kind: "word", word: "more" };
  return null;
}

// ---- views: each returns { text, interactive, media, state } ----

function listInteractive(body, button, rows, section) {
  return {
    type: "list",
    body: { text: clip(body, 1000) },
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

function buttonsInteractive(body, buttons) {
  return {
    type: "button",
    body: { text: clip(body, 1000) },
    action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: `bz:${b.id}`, title: clip(b.title, 20) } })) },
  };
}

function viewCategories(groups) {
  const lines = groups.map((g, i) => `${i + 1}. ${clip(g.name, NAME_MAX)} (${g.products.length})`);
  const head = "What would you like to see?";
  return {
    text: `${head}\n${lines.join("\n")}\n${HINT}`,
    interactive: listInteractive(head, "View categories", groups.map((g, i) => ({ id: i + 1, title: g.name, description: `${g.products.length} item${g.products.length === 1 ? "" : "s"}` })), "Categories"),
    media: [],
    state: { level: "cats", cats: groups.map((g) => g.name), cat: null, page: 0, shown: [] },
  };
}

function viewList(group, page, multi) {
  const pages = Math.max(1, Math.ceil(group.products.length / PAGE_SIZE));
  const pg = Math.min(Math.max(0, page), pages - 1);
  const slice = group.products.slice(pg * PAGE_SIZE, (pg + 1) * PAGE_SIZE);
  const head = (multi ? group.name : "Our products") + (pages > 1 ? ` (page ${pg + 1} of ${pages})` : "");
  const lines = [];
  const rows = [];
  slice.forEach((p, i) => {
    const price = money(p.price, p.currency);
    lines.push(`${i + 1}. ${clip(p.name, NAME_MAX)}${price ? " - " + price : ""}${soldOut(p) ? " (sold out)" : ""}`);
    rows.push({ id: i + 1, title: p.name, description: [price, soldOut(p) ? "sold out" : ""].filter(Boolean).join(" · ") });
  });
  let next = slice.length + 1;
  const extras = { more: null, back: null };
  if (pg < pages - 1) { extras.more = next; lines.push(`${next}. More products`); rows.push({ id: next, title: "More products", description: "See the next items" }); next++; }
  if (multi) { extras.back = next; lines.push(`${next}. Back to categories`); rows.push({ id: next, title: "Back to categories", description: "" }); }
  return {
    text: `${head}\n${lines.join("\n")}\n${HINT}`,
    interactive: listInteractive(head, "View items", rows, multi ? group.name : "Products"),
    media: [],
    state: { level: "list", cats: null, cat: group.name, page: pg, shown: slice.map((p) => p.id), extras },
  };
}

const IMG_RE = /^https:\/\/.+\.(jpe?g|png)(\?.*)?$/i;

function viewDetail(p, fromState) {
  const price = money(p.price, p.currency);
  const lines = [p.name];
  lines.push(price || "Ask us for the price");
  if (soldOut(p)) lines.push("Sold out right now");
  else if (p.stock_qty != null && Number(p.stock_qty) > 0 && Number(p.stock_qty) <= 5) lines.push(`Only ${Number(p.stock_qty)} left`);
  else lines.push("In stock");
  const desc = clip(p.description, 400);
  if (desc) lines.push("", desc);
  const body = lines.join("\n");
  const media = [];
  if (typeof p.image_url === "string" && IMG_RE.test(p.image_url)) media.push({ url: p.image_url, caption: clip(`${p.name}${price ? " - " + price : ""}`, 200) });
  return {
    text: `${body}\n\n1. Back to the list\n2. Main menu\n${HINT}`,
    interactive: buttonsInteractive(body, [{ id: 1, title: "Back to the list" }, { id: 2, title: "Main menu" }]),
    media,
    state: { level: "detail", cats: null, cat: fromState.cat, page: fromState.page, shown: [p.id] },
  };
}

function groupByName(groups, name) {
  return groups.find((g) => g.name === name) || null;
}

export function startView(products) {
  const { groups, multi } = groupProducts(products);
  if (!groups.length) return null;
  return multi ? viewCategories(groups) : viewList(groups[0], 0, false);
}

// The state machine. products = the business's enabled products now. state = the session or null.
// input = parseInput(...). Returns a view, { invalid: true, view } for a number or word that does
// not fit what was shown, or null when there is nothing to show (no products).
export function stepBrowse(products, state, input) {
  const { groups, multi } = groupProducts(products);
  if (!groups.length) return null;
  if (!state) return startView(products);
  const listOf = (name, page) => {
    const g = groupByName(groups, name) || groups[0];
    return viewList(g, page, multi);
  };
  const current = () => {
    if (state.level === "cats") return viewCategories(groups);
    if (state.level === "list") return listOf(state.cat, state.page);
    const p = products.find((x) => x.id === (state.shown || [])[0]);
    return p ? viewDetail(p, state) : listOf(state.cat, state.page);
  };
  if (!input) return null;
  if (input.kind === "word") {
    if (input.word === "menu") return startView(products);
    if (input.word === "back") {
      if (state.level === "detail") return listOf(state.cat, state.page);
      if (state.level === "list" && multi) return viewCategories(groups);
      return current();
    }
    if (input.word === "more") {
      if (state.level === "list" && state.extras && state.extras.more) return listOf(state.cat, state.page + 1);
      return { invalid: true, view: current() };
    }
  }
  const n = input.n;
  if (state.level === "cats") {
    const name = (state.cats || [])[n - 1];
    const g = name ? groupByName(groups, name) : null;
    return g ? viewList(g, 0, multi) : { invalid: true, view: current() };
  }
  if (state.level === "list") {
    const shown = state.shown || [];
    if (n >= 1 && n <= shown.length) {
      const p = products.find((x) => x.id === shown[n - 1]);
      if (!p) return { gone: true, view: listOf(state.cat, state.page) };
      return viewDetail(p, state);
    }
    const ex = state.extras || {};
    if (ex.more && n === ex.more) return listOf(state.cat, state.page + 1);
    if (ex.back && n === ex.back) return multi ? viewCategories(groups) : listOf(state.cat, state.page);
    return { invalid: true, view: current() };
  }
  // detail
  if (n === 1) return listOf(state.cat, state.page);
  if (n === 2) return startView(products);
  return { invalid: true, view: current() };
}

// ---- database side ----

export async function loadBrowseSettings(env, businessId) {
  const row = await selectOne(env, "commerce_settings", { business_id: businessId });
  if (!row || !row.browse_enabled) return null;
  const kw = Array.isArray(row.browse_keywords) && row.browse_keywords.length ? row.browse_keywords : DEFAULT_BROWSE_KEYWORDS;
  return { keywords: kw };
}

async function saveState(env, businessId, conversationId, state) {
  await query(
    env,
    "insert into browse_sessions (conversation_id, business_id, state, updated_at) values ($1::uuid, $2::uuid, $3::jsonb, now()) " +
      "on conflict (conversation_id) do update set state = excluded.state, updated_at = now()",
    [conversationId, businessId, JSON.stringify(state)]
  );
}

async function clearState(env, conversationId) {
  await query(env, "delete from browse_sessions where conversation_id = $1::uuid", [conversationId]);
}

// Returns { reply, interactive, media } when browsing handled the message, else null (the message
// goes on to the assistant). A running booking or flow chat never gets here: those engines run first.
export async function handleBrowse(env, businessId, conversation, text) {
  const settings = await loadBrowseSettings(env, businessId);
  if (!settings) return null;

  const rows = await query(env, "select state, updated_at from browse_sessions where conversation_id = $1::uuid", [conversation.id]);
  let state = null;
  if (rows[0]) {
    const fresh = Date.now() - new Date(rows[0].updated_at).getTime() <= SESSION_TTL_MS;
    let still = fresh;
    if (still) {
      // The session only counts while the last thing said in this chat is the view we showed.
      const last = await query(
        env,
        "select text from messages where conversation_id = $1::uuid and sender in ('assistant', 'owner') and media_type is null order by created_at desc limit 1",
        [conversation.id]
      );
      still = Boolean(last[0]) && last[0].text === rows[0].state.reply;
    }
    if (still) state = rows[0].state;
    else await clearState(env, conversation.id);
  }

  const input = parseInput(text);
  const trigger = matchKeywordRule([{ id: 1, enabled: true, match_type: "exact", keywords: settings.keywords }], text);
  let view = null;
  if (state && !input && trigger) {
    view = startView(await loadProducts(env, businessId)); // the trigger word again: start over
    if (!view) { await clearState(env, conversation.id); return null; }
  } else if (state) {
    if (!input) {
      await clearState(env, conversation.id); // a normal question: the assistant answers, the menu is closed
      return null;
    }
    const products = await loadProducts(env, businessId);
    const out = stepBrowse(products, state, input);
    if (!out) { await clearState(env, conversation.id); return null; }
    if (out.invalid) return finish(env, businessId, conversation, out.view, "Please pick a number from the list, or reply MENU to start again.\n\n");
    if (out.gone) return finish(env, businessId, conversation, out.view, "That item is no longer available.\n\n");
    view = out;
  } else {
    if (!trigger) return null;
    view = startView(await loadProducts(env, businessId));
    if (!view) return null; // nothing to show: let the assistant answer
  }
  return finish(env, businessId, conversation, view, "");
}

async function finish(env, businessId, conversation, view, prefix) {
  const reply = prefix + view.text;
  // The saved reply is what the customer sees, so the session can tell it is still the last thing said.
  await saveState(env, businessId, conversation.id, { ...view.state, reply });
  return { reply, interactive: view.interactive, media: view.media };
}

function loadProducts(env, businessId) {
  return query(
    env,
    "select id, name, description, price, currency, category, availability, stock_qty, image_url from products where business_id = $1::uuid and enabled = true order by created_at asc",
    [businessId]
  );
}
