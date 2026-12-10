import { normalizeText } from "./keywordReply.js";
import { priceLines, checkMinimum, fromCents } from "./orders.js";
import { clip, clipBody, money, listInteractive, buttonsInteractive } from "./chatFormat.js";

// F3: ordering in chat. The cart and the checkout questions, as a plain state machine (no database,
// no AI model). lib/orderEngine.js loads and saves the state; this file decides what is said next.
// Everything the customer sees is numbered text that works on every channel (web and Telegram turn it
// into tap buttons, E6b), plus a WhatsApp buttons or list message built from the same view.
// Prices and stock always come from the products table (lib/orders.js priceLines), never from the customer.

export const MAX_QTY = 99;
export const MAX_CART_LINES = 20;
export const CART_TTL_MS = 3 * 24 * 60 * 60 * 1000; // an untouched cart is forgotten after 3 days
export const STEP_TTL_MS = 30 * 60 * 1000; // a question left unanswered for 30 minutes is dropped (the cart stays)
const MAX_PAY_OPTIONS = 8;
const HINT = "Reply with the number.";

const CART_WORDS = new Set(["cart", "my cart", "basket", "view cart", "show cart"]);
const CHECKOUT_WORDS = new Set(["checkout", "check out", "place order", "place my order", "order"]);

export function isCartWord(text) { return CART_WORDS.has(normalizeText(text)); }
export function isCheckoutWord(text) { return CHECKOUT_WORDS.has(normalizeText(text)); }

function num(text) {
  const t = normalizeText(text);
  return /^\d{1,3}$/.test(t) ? Number(t) : null;
}
function word(text) { return normalizeText(text); }

// The cart priced against the products table now. Lines that cannot be sold any more are dropped with a note.
export function resolveCart(cart, products) {
  const items = [];
  const notes = [];
  let currency = null;
  for (const line of cart || []) {
    try {
      const r = priceLines([{ product_id: line.product_id, qty: line.qty }], products);
      if (currency && r.currency !== currency) { notes.push(`${r.items[0].name} was taken out (it uses a different currency).`); continue; }
      currency = r.currency;
      items.push(r.items[0]);
    } catch (err) {
      notes.push(`${err.message}. It was taken out of your cart.`);
    }
  }
  const subtotal = fromCents(items.reduce((s, i) => s + Math.round(i.unit_price * 100) * i.qty, 0));
  return { items, subtotal, currency: currency || "MWK", notes, cart: items.map((i) => ({ product_id: i.product_id, qty: i.qty })) };
}

function cartLines(r) {
  return [...r.items.map((i) => `- ${i.qty} x ${clip(i.name, 40)} = ${money(i.line_total, r.currency)}`), `Total: ${money(r.subtotal, r.currency)}`];
}

const view = (text, interactive, step, extra = {}) => ({ reply: text, interactive: interactive || null, step, ...extra });

// A view with a note in front (what was added, what went wrong). On WhatsApp the buttons or list carry
// their own body text, so the note has to go in there too or the customer would not see it.
function prefixed(q, head, extra = {}) {
  if (!head) return { ...q, ...extra };
  const out = { ...q, reply: `${head}\n\n${q.reply}`, ...extra };
  if (q.interactive) out.interactive = { ...q.interactive, body: { text: clipBody(`${head}\n\n${q.interactive.body.text}`, 1000) } };
  return out;
}

const IDLE = { name: "idle" };

function viewEmpty(prefix = "") {
  return view(`${prefix}Your cart is empty. Reply MENU to see our products.`, null, IDLE, { cart: [] });
}

export function viewCart(r, prefix = "", notesFirst = true) {
  const head = [...(notesFirst ? r.notes : []), prefix].filter(Boolean).join("\n");
  const body = ["Your cart:", ...cartLines(r)].join("\n");
  const text = `${head ? head + "\n\n" : ""}${body}\n\n1. Add more items\n2. Checkout\n3. Clear cart\n${HINT}`;
  return view(text, buttonsInteractive(`${head ? head + "\n\n" : ""}${body}`, [{ id: 1, title: "Add more" }, { id: 2, title: "Checkout" }, { id: 3, title: "Clear cart" }]), { name: "cart" }, { cart: r.cart });
}

export function viewQty(p) {
  const price = money(p.price, p.currency);
  const cap = p.stock_qty != null && Number(p.stock_qty) > 0 ? ` (up to ${Math.min(MAX_QTY, Number(p.stock_qty))})` : "";
  return view(`How many ${clip(p.name, 40)} would you like?${price ? ` ${price} each.` : ""}\nReply with a number${cap}, for example 2.`, null, { name: "qty", pending: p.id });
}

// Called after the customer picks "Order this" on a product page.
export function beginAdd(products, cart, productId) {
  const p = products.find((x) => x.id === productId);
  if (!p) return viewEmpty("That item is no longer available. ");
  const ok = resolveCart([{ product_id: p.id, qty: 1 }], products);
  if (!ok.items.length) return view(`${ok.notes[0] || "That item is not available right now."}\n\nReply MENU to see our products.`, null, IDLE, { cart });
  if (!(cart.length < MAX_CART_LINES) && !cart.some((l) => l.product_id === p.id)) return viewCart(resolveCart(cart, products), "Your cart is full. Check out or clear it first.");
  return { ...viewQty(p), cart };
}

// ---- checkout ----

function nextQuestion(ctx, r, draft) {
  if (!draft.name) return view("What name should we put on the order?", null, { name: "name", draft });
  if (!draft.phone) return view("What phone number can we reach you on?", null, { name: "phone", draft });
  if (!draft.how) {
    if (ctx.settings.requireAddress) draft.how = "delivery";
    else {
      return view(`How would you like to get your order?\n1. Delivery\n2. I will pick it up\n${HINT}`,
        buttonsInteractive("How would you like to get your order?", [{ id: 1, title: "Delivery" }, { id: 2, title: "I will pick it up" }]), { name: "how", draft });
    }
  }
  if (draft.how === "delivery" && !draft.address) return view("Please type your delivery address (area, street and a landmark).", null, { name: "address", draft });
  const pays = (ctx.settings.payments || []).slice(0, MAX_PAY_OPTIONS);
  if (pays.length && draft.payment === undefined) {
    const lines = pays.map((m, i) => `${i + 1}. ${clip(m, 40)}`);
    const interactive = pays.length <= 3
      ? buttonsInteractive("How would you like to pay?", pays.map((m, i) => ({ id: i + 1, title: m })))
      : listInteractive("How would you like to pay?", "Payment options", pays.map((m, i) => ({ id: i + 1, title: m })), "Payment");
    return view(`How would you like to pay?\n${lines.join("\n")}\n${HINT}`, interactive, { name: "pay", draft, payOptions: pays });
  }
  draft.shownTotal = r.subtotal; // checked again at Confirm: if a price moved meanwhile, the customer sees the new summary first
  const body = ["Please check your order:", ...cartLines(r),
    `Name: ${clip(draft.name, 60)}`,
    ...(draft.phone ? [`Phone: ${clip(draft.phone, 20)}`] : []),
    draft.how === "delivery" ? `Delivery: ${clip(draft.address, 200)}` : "Pickup: you will collect it",
    ...(draft.payment ? [`Payment: ${clip(draft.payment, 40)}`] : [])].join("\n");
  return view(`${body}\n\n1. Confirm order\n2. Change my details\n3. Cancel\n${HINT}`,
    buttonsInteractive(body, [{ id: 1, title: "Confirm order" }, { id: 2, title: "Change details" }, { id: 3, title: "Cancel" }]), { name: "confirm", draft });
}

export function startCheckout(ctx, cart, products, prefix = "", source = "chat") {
  const r = resolveCart(cart, products);
  if (!r.items.length) return viewEmpty(r.notes.length ? r.notes.join("\n") + "\n\n" : "");
  try { checkMinimum(r.subtotal, ctx.settings.minOrder ? { min_order: ctx.settings.minOrder } : null); } catch (err) { return { ...viewCart(r, err.message + ". Add more items to continue."), cart: r.cart }; }
  const draft = { how: undefined, source };
  if (ctx.customer.name) draft.name = ctx.customer.name;
  if (ctx.customer.phone) draft.phone = ctx.customer.phone;
  const q = nextQuestion(ctx, r, draft);
  return prefixed(q, [...r.notes, prefix].filter(Boolean).join("\n"), { cart: r.cart });
}

// The customer's cart from the WhatsApp catalogue (F2b): straight into checkout.
export function fromCatalogueCart(ctx, items, products, opts = {}) {
  const cart = [];
  const dropped = [];
  for (const it of items) {
    const qty = Math.min(MAX_QTY, Math.max(1, Math.floor(Number(it.qty)) || 1));
    const have = cart.find((l) => l.product_id === it.id);
    if (have) have.qty = Math.min(MAX_QTY, have.qty + qty);
    else if (cart.length < MAX_CART_LINES) cart.push({ product_id: it.id, qty });
  }
  const r = resolveCart(cart, products);
  dropped.push(...r.notes); // items that cannot be ordered are named, the rest goes on
  if (!r.items.length) return null;
  if (opts.note) dropped.push(opts.note);
  const lines = [opts.heading || "Thanks! We got your cart:", ...cartLines(r)];
  return { ...startCheckout(ctx, r.cart, products, [...dropped, lines.join("\n")].join("\n"), opts.source || "catalogue"), cart: r.cart };
}

// What to do with one message. mode "step": only continue a question that is open. mode "entry": also
// understand CART and CHECKOUT when nothing is open. Returns null when this is not an ordering message.
export function stepOrder(ctx, cart, step, text, mode) {
  const w = word(text);
  const n = num(text);
  const name = (step && step.name) || "idle";
  const r = () => resolveCart(cart, ctx.products);

  if (name === "idle") {
    if (mode !== "entry") return null;
    if (isCartWord(text)) { const rc = r(); return rc.items.length ? viewCart(rc) : viewEmpty(rc.notes.length ? rc.notes.join("\n") + "\n\n" : ""); }
    if (isCheckoutWord(text)) return startCheckout(ctx, cart, ctx.products);
    return null;
  }

  // Words that leave the question without losing the cart.
  if (w === "menu" || w === "products" || w === "catalogue" || w === "catalog") return { toBrowse: true, step: IDLE, cart };
  if (name !== "cart" && (w === "cancel" || w === "stop")) {
    const rc = r();
    return rc.items.length ? viewCart(rc, "Checkout stopped. Your cart is kept.") : viewEmpty();
  }
  if (isCartWord(text)) { const rc = r(); return rc.items.length ? viewCart(rc) : viewEmpty(); }

  if (name === "qty") {
    const p = ctx.products.find((x) => x.id === step.pending);
    if (!p) return viewEmpty("That item is no longer available. ");
    if (n === null) return null; // a normal question: the assistant answers, the cart stays
    if (n < 1 || n > MAX_QTY) return { ...viewQty(p), reply: `Please reply with a number from 1 to ${MAX_QTY}.\n\n${viewQty(p).reply}`, cart };
    const have = (cart.find((l) => l.product_id === p.id) || { qty: 0 }).qty;
    const total = have + n;
    if (p.stock_qty != null && total > Number(p.stock_qty)) {
      const left = Math.max(0, Number(p.stock_qty) - have);
      return { ...viewQty(p), reply: left > 0 ? `Only ${left} more ${clip(p.name, 40)} in stock${have ? ` (you already have ${have})` : ""}. Reply with a number up to ${left}.` : `You already have all of our ${clip(p.name, 40)} in stock in your cart.`, cart };
    }
    const next = cart.some((l) => l.product_id === p.id) ? cart.map((l) => (l.product_id === p.id ? { ...l, qty: total } : l)) : [...cart, { product_id: p.id, qty: total }];
    return viewCart(resolveCart(next, ctx.products), `Added ${n} x ${clip(p.name, 40)}.`, false);
  }

  if (name === "cart") {
    if (w === "checkout" || w === "check out" || n === 2) return startCheckout(ctx, cart, ctx.products);
    if (n === 1) return { toBrowse: true, step: IDLE, cart };
    if (n === 3 || w === "clear" || w === "clear cart") return viewEmpty("Your cart was cleared. ");
    if (n !== null) return viewCart(r(), "Please pick a number from the list.");
    return null;
  }

  const draft = { ...(step.draft || {}) };
  const rc = r();
  if (!rc.items.length) return viewEmpty(rc.notes.length ? rc.notes.join("\n") + "\n\n" : "");
  const again = (prefix) => prefixed(nextQuestion(ctx, rc, draft), prefix, { cart: rc.cart });
  const go = () => ({ ...nextQuestion(ctx, rc, draft), cart: rc.cart });

  if (name === "name") {
    const v = String(text || "").replace(/\s+/g, " ").trim();
    if (v.length < 2) return again("Please type your name.");
    if (v.includes("?") || v.split(" ").length > 5) return null; // a question, not a name: the assistant answers
    draft.name = v.slice(0, 60);
    return go();
  }
  if (name === "phone") {
    const digits = String(text || "").replace(/[^\d]/g, "");
    if (digits.length < 7 || digits.length > 15 || !/^\+?[\d\s-]+$/.test(String(text || "").trim())) return again("That does not look like a phone number.");
    draft.phone = digits;
    return go();
  }
  if (name === "how") {
    if (n === 1) { draft.how = "delivery"; return go(); }
    if (n === 2) { draft.how = "pickup"; draft.address = ""; return go(); }
    if (n !== null) return again("Please pick a number from the list.");
    return null;
  }
  if (name === "address") {
    const v = String(text || "").replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join(", ").trim();
    if (v.includes("?")) return null; // a question, not an address
    if (v.length < 5) return again("Please give a little more detail.");
    draft.address = v.slice(0, 300);
    return go();
  }
  if (name === "pay") {
    const opts = step.payOptions || [];
    if (n !== null && n >= 1 && n <= opts.length) { draft.payment = opts[n - 1]; return go(); }
    if (n !== null) return again("Please pick a number from the list.");
    return null;
  }
  if (name === "confirm") {
    if (n === 1) {
      if (draft.shownTotal !== undefined && draft.shownTotal !== rc.subtotal) return again("Prices or stock changed while you were checking out. Please check your order again.");
      return { place: { draft, items: rc.items, subtotal: rc.subtotal, currency: rc.currency }, cart: rc.cart, step };
    }
    if (n === 2) {
      const fresh = { redo: true, source: draft.source };
      if (ctx.customer.phone) fresh.phone = ctx.customer.phone;
      const q = nextQuestion(ctx, rc, fresh);
      return { ...q, cart: rc.cart };
    }
    if (n === 3) return viewCart(rc, "Checkout cancelled. Your cart is kept.");
    if (n !== null) return again("Please pick a number from the list.");
    return null;
  }
  return null;
}

export function placedReply(order, place) {
  const first = String(place.draft.name || "").split(" ")[0];
  const lines = place.items.map((i) => `- ${i.qty} x ${clip(i.name, 40)}`);
  return [
    `Thank you${first ? ", " + first : ""}! Your order #${order.order_no} is in.`,
    ...lines,
    `Total: ${money(place.subtotal, place.currency)}`,
    place.draft.how === "delivery" ? `Delivery to: ${clip(place.draft.address, 200)}` : "Pickup: you will collect it",
    "",
    "We will confirm it with you shortly.",
  ].join("\n");
}
