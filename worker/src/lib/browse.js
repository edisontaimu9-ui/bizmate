import { subscribeBackInStock } from "./stockNotify.js";
import { query, selectOne } from "./db.js";
import { normalizeText, matchKeywordRule } from "./keywordReply.js";
import { clip, money, listInteractive, buttonsInteractive } from "./chatFormat.js";
import { startAdd } from "./orderEngine.js";

export { money };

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
  if (t === "notify me" || t === "notify" || t === "tell me" || t === "remind me" || t === "tell me when it is back") return { kind: "word", word: "notify" }; // F10
  return null;
}

// ---- views: each returns { text, interactive, media, state } ----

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
    metaIds: group.products.map((p) => p.id), // F2b: the whole category, not just this page
    heading: multi ? group.name : "Our products",
    section: multi ? group.name : "Products",
  };
}

const IMG_RE = /^https:\/\/.+\.(jpe?g|png)(\?.*)?$/i;

function viewDetail(p, fromState, canOrder = false, canNotify = false) {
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
  // F3: with ordering in chat on, a product that can be bought gets "Order this" as option 1.
  const orderable = Boolean(canOrder) && !soldOut(p);
  // F10: a sold out product can offer "Tell me when it is back" (when the owner turned that on).
  const notifiable = Boolean(canNotify) && soldOut(p);
  const opts = orderable ? ["Order this", "Back to the list", "Main menu"] : notifiable ? ["Tell me when it is back", "Back to the list", "Main menu"] : ["Back to the list", "Main menu"];
  return {
    text: `${body}\n\n${opts.map((o, i) => `${i + 1}. ${o}`).join("\n")}\n${HINT}`,
    interactive: buttonsInteractive(body, opts.map((o, i) => ({ id: i + 1, title: o }))),
    media,
    state: { level: "detail", cats: null, cat: fromState.cat, page: fromState.page, shown: [p.id], orderable, notifiable },
    metaSingle: p.id, // F2b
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
export function stepBrowse(products, state, input, opts = {}) {
  const canOrder = Boolean(opts.canOrder);
  const canNotify = Boolean(opts.canNotify);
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
    return p ? viewDetail(p, state, canOrder, canNotify) : listOf(state.cat, state.page);
  };
  if (!input) return null;
  if (input.kind === "word") {
    if (input.word === "menu") return startView(products);
    if (input.word === "back") {
      if (state.level === "detail") return listOf(state.cat, state.page);
      if (state.level === "list" && multi) return viewCategories(groups);
      return current();
    }
    if (input.word === "notify") {
      if (state.level === "detail" && state.notifiable && canNotify) return { notify: (state.shown || [])[0] }; // F10
      return { invalid: true, view: current() };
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
      return viewDetail(p, state, canOrder, canNotify);
    }
    const ex = state.extras || {};
    if (ex.more && n === ex.more) return listOf(state.cat, state.page + 1);
    if (ex.back && n === ex.back) return multi ? viewCategories(groups) : listOf(state.cat, state.page);
    return { invalid: true, view: current() };
  }
  // detail
  if (state.orderable && canOrder) {
    if (n === 1) return { order: (state.shown || [])[0] }; // F3: add this to the cart
    if (n === 2) return listOf(state.cat, state.page);
    if (n === 3) return startView(products);
    return { invalid: true, view: current() };
  }
  if (state.notifiable && canNotify) {
    if (n === 1) return { notify: (state.shown || [])[0] }; // F10: tell me when it is back
    if (n === 2) return listOf(state.cat, state.page);
    if (n === 3) return startView(products);
    return { invalid: true, view: current() };
  }
  if (n === 1) return listOf(state.cat, state.page);
  if (n === 2) return startView(products);
  return { invalid: true, view: current() };
}

// ---- database side ----

// F2b: a product can be sent from the WhatsApp catalogue only if the catalogue really has it.
// Sync sends enabled products with a price and an https photo (lib/catalogItems.js), and a product
// created after the last Sync button press is not in Meta yet. With no sync time on record (the owner
// uploads the CSV by hand) we trust that the catalogue is up to date.
export function syncable(p, syncedAt) {
  if (!p.enabled) return false;
  const price = Number(p.price);
  if (p.price == null || !Number.isFinite(price) || price <= 0) return false;
  if (typeof p.image_url !== "string" || !p.image_url.startsWith("https://")) return false;
  if (syncedAt && p.created_at && new Date(p.created_at).getTime() > new Date(syncedAt).getTime()) return false;
  return true;
}

const META_MAX_ITEMS = 30;

// What to send as catalogue messages for a view, or null (then the normal menu is sent).
// cfg = { catalogId, syncedAt }. Categories and notes (a bad number) always use the normal menu.
export function metaFor(view, products, cfg) {
  if (!cfg || !view || view.noMeta) return null;
  if (view.state.level === "list" && view.metaIds) {
    const byId = new Map(products.map((p) => [p.id, p]));
    const items = view.metaIds.map((id) => byId.get(id)).filter((p) => p && syncable(p, cfg.syncedAt)).slice(0, META_MAX_ITEMS).map((p) => p.id);
    if (!items.length) return null;
    return { kind: "list", catalogId: cfg.catalogId, heading: view.heading, section: view.section, items };
  }
  if (view.state.level === "detail" && view.metaSingle) {
    const p = products.find((x) => x.id === view.metaSingle);
    if (!p || !syncable(p, cfg.syncedAt)) return null;
    return { kind: "single", catalogId: cfg.catalogId, id: p.id, body: clip(p.description, 300) };
  }
  return null;
}

// The Meta interactive message for metaFor's result.
export function metaInteractive(meta) {
  if (meta.kind === "single") {
    const out = { type: "product", action: { catalog_id: String(meta.catalogId), product_retailer_id: meta.id }, footer: { text: "Reply BACK for the list or MENU" } };
    if (meta.body) out.body = { text: clip(meta.body, 1000) };
    return out;
  }
  return {
    type: "product_list",
    header: { type: "text", text: clip(meta.heading, 60) },
    body: { text: "Tap an item to see it. You can add items to a cart and send it to us." },
    footer: { text: "Reply MENU to start again" },
    action: { catalog_id: String(meta.catalogId), sections: [{ title: clip(meta.section || "Products", 24), product_items: meta.items.map((id) => ({ product_retailer_id: id })) }] },
  };
}

export async function loadBrowseSettings(env, businessId, given) {
  const row = given === undefined ? await selectOne(env, "commerce_settings", { business_id: businessId }) : given;
  if (!row || !row.browse_enabled) return null;
  const kw = Array.isArray(row.browse_keywords) && row.browse_keywords.length ? row.browse_keywords : DEFAULT_BROWSE_KEYWORDS;
  let meta = null;
  if (row.browse_meta) {
    const cat = await selectOne(env, "catalog_settings", { business_id: businessId });
    const id = cat && String(cat.catalog_id || "").trim();
    if (id) meta = { catalogId: id, syncedAt: cat.last_synced_at || null };
  }
  return { keywords: kw, meta, chatOrders: Boolean(row.enabled && row.chat_orders), stockNotify: Boolean(row.enabled && row.stock_notify) };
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
// opts.row: the commerce_settings row, when the caller already has it. opts.force: show the menu even
// though the text is not a trigger word (the cart's "Add more items", F3).
export async function handleBrowse(env, businessId, conversation, text, opts = {}) {
  const settings = await loadBrowseSettings(env, businessId, opts.row);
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
  const trigger = opts.force || matchKeywordRule([{ id: 1, enabled: true, match_type: "exact", keywords: settings.keywords }], text);
  let view = null;
  let products = null;
  if (state && !input && trigger) {
    products = await loadProducts(env, businessId);
    view = startView(products); // the trigger word again: start over
    if (!view) { await clearState(env, conversation.id); return null; }
  } else if (state) {
    if (!input) {
      await clearState(env, conversation.id); // a normal question: the assistant answers, the menu is closed
      return null;
    }
    products = await loadProducts(env, businessId);
    const out = stepBrowse(products, state, input, { canOrder: settings.chatOrders, canNotify: settings.stockNotify });
    if (!out) { await clearState(env, conversation.id); return null; }
    if (out.notify) {
      // F10: "Tell me when it is back": a waiting list entry, one message later, once.
      await clearState(env, conversation.id);
      const r = await subscribeBackInStock(env, businessId, conversation, out.notify);
      return { reply: r.reply, interactive: null, media: [], meta: null };
    }
    if (out.order) {
      // F3: "Order this". The menu closes and the cart takes over from here.
      await clearState(env, conversation.id);
      const added = await startAdd(env, businessId, conversation, out.order, opts.row);
      return added ? { reply: added.reply, interactive: added.interactive, media: [], meta: null } : null;
    }
    if (out.invalid) return finish(env, businessId, conversation, out.view, "Please pick a number from the list, or reply MENU to start again.\n\n", null);
    if (out.gone) return finish(env, businessId, conversation, out.view, "That item is no longer available.\n\n", null);
    view = out;
  } else {
    if (!trigger) return null;
    products = await loadProducts(env, businessId);
    view = startView(products);
    if (!view) return null; // nothing to show: let the assistant answer
  }
  return finish(env, businessId, conversation, view, "", metaFor(view, products || [], settings.meta));
}

async function finish(env, businessId, conversation, view, prefix, meta) {
  const reply = prefix + view.text;
  // The saved reply is what the customer sees, so the session can tell it is still the last thing said.
  await saveState(env, businessId, conversation.id, { ...view.state, reply });
  return { reply, interactive: view.interactive, media: view.media, meta: meta || null };
}

function loadProducts(env, businessId) {
  return query(
    env,
    "select id, name, description, price, currency, category, availability, stock_qty, image_url, enabled, created_at from products where business_id = $1::uuid and enabled = true order by created_at asc",
    [businessId]
  );
}
