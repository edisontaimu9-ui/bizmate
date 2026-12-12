import { query, selectOne, updateOne } from "./db.js";
import { HttpError } from "./http.js";
import { checkMinimum } from "./orders.js";
import { takeOrderNo, insertOrder } from "./orderStore.js";
import { profileLabel } from "./customerProfile.js";
import { isCodMethod, COD_LABEL, codQuestion } from "./paymentInfo.js";
import { ONLINE_LABEL, onlineAvailable, orderPayLink } from "./orderPay.js";
import { stepOrder, beginAdd, fromCatalogueCart, placedReply, viewCart, resolveCart, isCartWord, isCheckoutWord, CART_TTL_MS, STEP_TTL_MS } from "./orderChat.js";

// F3: ordering in chat, the database side. lib/orderChat.js decides what is said; this file loads and
// saves the cart and the open question (order_sessions, one row per chat) and places the order.
// A cart lives 3 days and belongs to the chat. An open question lives 30 minutes and only counts while
// it is still the last thing said in the chat, so a number typed later is never read as an answer.

const IDLE = { name: "idle" };

// Ordering in chat needs: orders on, ordering in chat on, and the product menu on (that is where items are picked).
export async function loadOrdering(env, businessId, row) {
  const c = row === undefined ? await selectOne(env, "commerce_settings", { business_id: businessId }) : row;
  if (!c || !c.enabled || !c.chat_orders || !c.browse_enabled) return null;
  const bs = await selectOne(env, "business_settings", { business_id: businessId }).catch(() => null);
  const payments = (bs && Array.isArray(bs.payment_methods) ? bs.payment_methods : [])
    .map((m) => String(m || "").replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean);
  // F7: with the cash on delivery switch on, "Cash on delivery" is one of the ways to pay at checkout.
  if (c.cod_confirm && !payments.some(isCodMethod)) payments.push(COD_LABEL);
  if (await onlineAvailable(env, businessId)) payments.unshift(ONLINE_LABEL);
  return { requireAddress: !!c.require_address, minOrder: Number(c.min_order) || 0, payments, codConfirm: !!c.cod_confirm };
}

async function loadSession(env, conversation) {
  const rows = await query(env, "select cart, step, cart_updated_at, updated_at from order_sessions where conversation_id = $1::uuid", [conversation.id]);
  const r = rows[0];
  if (!r) return { cart: [], step: IDLE, exists: false };
  if (Date.now() - new Date(r.cart_updated_at).getTime() > CART_TTL_MS) {
    await query(env, "delete from order_sessions where conversation_id = $1::uuid", [conversation.id]);
    return { cart: [], step: IDLE, exists: false };
  }
  let step = r.step && r.step.name ? r.step : IDLE;
  if (step.name !== "idle") {
    let fresh = Date.now() - new Date(r.updated_at).getTime() <= STEP_TTL_MS;
    if (fresh) {
      const last = await query(
        env,
        "select text from messages where conversation_id = $1::uuid and sender in ('assistant', 'owner') and media_type is null order by created_at desc limit 1",
        [conversation.id]
      );
      fresh = Boolean(last[0]) && last[0].text === step.reply;
    }
    if (!fresh) step = IDLE;
  }
  return { cart: Array.isArray(r.cart) ? r.cart : [], step, exists: true };
}

async function saveSession(env, businessId, conversation, cart, step, reply) {
  const saved = { ...step };
  if (reply !== undefined) saved.reply = reply;
  await query(
    env,
    "insert into order_sessions (conversation_id, business_id, cart, step, cart_updated_at, updated_at) values ($1::uuid, $2::uuid, $3::jsonb, $4::jsonb, now(), now()) " +
      "on conflict (conversation_id) do update set cart = excluded.cart, step = excluded.step, " +
      "cart_updated_at = case when order_sessions.cart is distinct from excluded.cart then now() else order_sessions.cart_updated_at end, updated_at = now()",
    [conversation.id, businessId, JSON.stringify(cart), JSON.stringify(saved)]
  );
}

function loadProducts(env, businessId) {
  return query(
    env,
    "select id, name, sku, price, currency, enabled, availability, stock_qty, type from products where business_id = $1::uuid and enabled = true",
    [businessId]
  );
}

async function context(env, businessId, conversation, ordering) {
  const [products, cust] = await Promise.all([
    loadProducts(env, businessId),
    selectOne(env, "customers", { id: conversation.customer_id }),
  ]);
  const isWa = (conversation.channel || "whatsapp") === "whatsapp";
  return {
    ctx: {
      products,
      settings: ordering,
      customer: { name: cust && cust.name ? String(cust.name).trim() : "", phone: isWa && cust && cust.whatsapp_number ? String(cust.whatsapp_number) : "" },
    },
    cust,
  };
}

// mode "step": continue an open question only. mode "entry": also CART and CHECKOUT when nothing is open.
// Returns null (not an ordering message), { toBrowse: true }, or { reply, interactive, placed? }.
export async function handleOrder(env, businessId, conversation, text, mode, row) {
  const ordering = await loadOrdering(env, businessId, row);
  if (!ordering) return null;
  const sess = await loadSession(env, conversation);
  const idle = sess.step.name === "idle";
  if (idle && (mode !== "entry" || !(isCartWord(text) || isCheckoutWord(text)))) return null;

  const { ctx, cust } = await context(env, businessId, conversation, ordering);
  const out = stepOrder(ctx, sess.cart, sess.step, text, mode);
  if (!out) {
    if (!idle) await saveSession(env, businessId, conversation, sess.cart, IDLE); // a normal question: the cart stays, the question is closed
    return null;
  }
  if (out.toBrowse) {
    await saveSession(env, businessId, conversation, out.cart || sess.cart, IDLE);
    return { toBrowse: true };
  }
  if (out.place) return place(env, businessId, conversation, cust, ctx, out);
  await saveSession(env, businessId, conversation, out.cart || sess.cart, out.step, out.reply);
  return { reply: out.reply, interactive: out.interactive };
}

async function place(env, businessId, conversation, cust, ctx, out) {
  const { draft, items, subtotal, currency } = out.place;
  try {
    checkMinimum(subtotal, ctx.settings.minOrder ? { min_order: ctx.settings.minOrder } : null);
    const orderNo = await takeOrderNo(env, businessId);
    const made = await insertOrder(env, {
      businessId,
      orderNo,
      customerId: conversation.customer_id,
      conversationId: conversation.id,
      channel: conversation.channel || "whatsapp",
      paymentMethod: draft.payment || "",
      subtotal,
      currency,
      customerName: draft.name || (cust ? profileLabel(cust) : "Customer"),
      customerPhone: draft.phone || "",
      deliveryAddress: draft.how === "delivery" ? draft.address || "" : "",
      note: draft.how === "delivery" ? "" : "Pickup: the customer collects it",
      actorUid: null,
      assignedTo: conversation.assigned_to || null, // the person holding the chat gets the order
      items,
      source: draft.source === "catalogue" ? "catalogue" : "chat",
      eventDetail: draft.source === "catalogue" ? "Placed by the customer from the catalogue cart" : "Placed by the customer in chat",
      paymentStatus: isCodMethod(draft.payment) ? "cod" : "unpaid", // F7
    });
    await query(env, "delete from order_sessions where conversation_id = $1::uuid", [conversation.id]);
    if (cust && !String(cust.name || "").trim() && draft.name) {
      await updateOne(env, "customers", { id: cust.id }, { name: String(draft.name).slice(0, 60) }).catch(() => {});
    }
    let reply = placedReply({ order_no: made.order_no }, out.place);
    // F7: cash on delivery: the customer is asked to reply YES, and the order waits for it.
    if (ctx.settings.codConfirm && isCodMethod(draft.payment)) {
      await query(env, "update orders set cod_asked_at = now() where id = $1::uuid and business_id = $2::uuid", [made.id, businessId]);
      reply += "\n\n" + codQuestion({ order_no: made.order_no, total: subtotal, currency });
    }
    if (draft.payment === ONLINE_LABEL) {
      const url = await orderPayLink(env, businessId, made.id);
      reply += url ? `\n\nPay here: ${url}` : "\n\nThe payment link could not be made. We will send you payment details.";
    }
    return {
      reply,
      interactive: null,
      placed: { id: made.id, order_no: made.order_no, total: subtotal, currency, name: draft.name || "", items: items.reduce((n, i) => n + i.qty, 0), assigned_to: conversation.assigned_to || null },
    };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    // Stock or price moved while the customer was checking out: say so and show the cart again.
    const r = resolveCart(out.cart, ctx.products);
    const v = r.items.length ? viewCart(r, `Sorry, we could not place the order: ${err.message}.`) : { reply: `Sorry, we could not place the order: ${err.message}.\n\nYour cart is empty. Reply MENU to see our products.`, interactive: null, step: IDLE, cart: [] };
    await saveSession(env, businessId, conversation, v.cart, v.step, v.reply);
    return { reply: v.reply, interactive: v.interactive };
  }
}

// "Order this" on a product page (called by the product menu).
export async function startAdd(env, businessId, conversation, productId, row) {
  const ordering = await loadOrdering(env, businessId, row);
  if (!ordering) return null;
  const sess = await loadSession(env, conversation);
  const { ctx } = await context(env, businessId, conversation, ordering);
  const out = beginAdd(ctx.products, sess.cart, productId);
  await saveSession(env, businessId, conversation, out.cart || sess.cart, out.step, out.reply);
  return { reply: out.reply, interactive: out.interactive };
}

// F8: "REORDER": the last order rebuilt as the cart (items = [{ id, qty }]) and straight on to checkout.
export async function startReorder(env, businessId, conversation, items, row, note) {
  const ordering = await loadOrdering(env, businessId, row);
  if (!ordering || !items.length) return null;
  const { ctx } = await context(env, businessId, conversation, ordering);
  const out = fromCatalogueCart(ctx, items, ctx.products, { heading: "Here is your last order at today's prices:", source: "chat", note });
  if (!out) return null;
  await saveSession(env, businessId, conversation, out.cart, out.step, out.reply);
  return { reply: out.reply, interactive: out.interactive };
}

// A cart sent from the WhatsApp catalogue (F2b): items = [{ id, qty }]. Null when ordering in chat is off
// or nothing in it can be ordered; the caller then hands the chat to a person as before.
export async function handleCatalogCart(env, businessId, conversation, items, row) {
  const ordering = await loadOrdering(env, businessId, row);
  if (!ordering || !items.length) return null;
  const { ctx } = await context(env, businessId, conversation, ordering);
  const out = fromCatalogueCart(ctx, items, ctx.products);
  if (!out) return null;
  await saveSession(env, businessId, conversation, out.cart, out.step, out.reply);
  return { reply: out.reply, interactive: out.interactive };
}
