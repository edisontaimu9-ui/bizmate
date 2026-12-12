import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

// F1: the Orders page. Staff create orders for a customer, move them along and keep notes.
// The server decides everything that matters (prices, stock, who may move what); this page only asks.

initializeApp(firebaseConfig);
onAuthStateChanged(getAuth(), (user) => {
  if (!user) window.location.href = "../login.html";
  else start();
});

const $ = (id) => document.getElementById(id);
const LABEL = { draft: "Cart", placed: "New", confirmed: "Confirmed", packed: "Packed", out_for_delivery: "Out for delivery", delivered: "Delivered", cancelled: "Cancelled" };
const PAY = { unpaid: "Unpaid", paid: "Paid", cod: "Cash on delivery", refunded: "Refunded" };
const NOTIFY_KEYS = [["placed", "Order received (orders you create here)"], ["confirmed", "Confirmed"], ["packed", "Packed"], ["out_for_delivery", "Out for delivery (or ready to collect)"], ["delivered", "Delivered"], ["cancelled", "Cancelled"], ["paid", "Payment received"], ["tracking", "A new tracking note"]];
const STEP_BTN = { confirmed: "Confirm", packed: "Mark packed", out_for_delivery: "Out for delivery", delivered: "Mark delivered", cancelled: "Cancel order" };

let role = "";
let team = null;
let products = [];
let lines = []; // { product_id, qty }
let customer = null; // { id, label }
let openId = null;
let searchTimer = null;
let customerTimer = null;

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function money(n, cur) {
  return `${esc(cur || "MWK")} ${Number(n || 0).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`;
}
function when(iso) {
  try {
    return new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Blantyre", dateStyle: "medium", timeStyle: "short" });
  } catch {
    return "";
  }
}
function showError(msg, id = "error-text") {
  const el = $(id);
  el.textContent = msg;
  el.classList.add("visible");
}
function hideError(id = "error-text") {
  $(id).classList.remove("visible");
}

async function start() {
  try {
    const s = await apiFetch("/api/commerce-settings");
    role = s.role || "";
    if (role === "agent") renderAgent(s);
    else {
      $("export-card").style.display = "block";
      renderSettings(s);
      if (s.enabled) applyReorderFromUrl();
    }
  } catch (err) {
    showError(err.message);
  }
}

// F4: an agent only works on the orders assigned to them. No settings, no new orders, no assigning.
function renderAgent(s) {
  for (const id of ["off-card", "browse-card", "new-card", "settings-card", "assigned"]) { const el = $(id); if (el) el.style.display = "none"; }
  $("page-sub").textContent = "The orders assigned to you. Confirm, pack and deliver them, and add notes.";
  $("on-area").style.display = "block";
  if (!s.enabled) { $("empty-state").textContent = "Orders are not turned on yet."; }
  loadOrders();
}

async function loadTeam() {
  if (team) return team;
  try {
    const t = await apiFetch("/api/team");
    team = (t.members || []).map((m) => ({ uid: m.uid, label: (m.display_name || (m.email || "").split("@")[0] || "Team member") + " (" + m.role + ")" }));
  } catch {
    team = [];
  }
  return team;
}

const META_HINT = $("b-meta-hint").textContent;
function renderBrowse(s) {
  $("b-on").checked = !!s.browse_enabled;
  $("b-meta").checked = !!s.browse_meta;
  $("b-meta-hint").textContent = META_HINT + (s.catalog_ready === false ? " No catalogue ID is saved yet." : "");
  $("b-words").value = (s.browse_keywords || []).join(", ");
}
$("b-save").addEventListener("click", async () => {
  hideError();
  try {
    const s = await apiFetch("/api/commerce-settings", { method: "PATCH", body: { browse_enabled: $("b-on").checked, browse_meta: $("b-meta").checked, browse_keywords: $("b-words").value } });
    renderBrowse(s);
    $("b-saved").style.display = "block";
    setTimeout(() => { $("b-saved").style.display = "none"; }, 2500);
  } catch (err) {
    showError(err.message);
  }
});

function renderSettings(s) {
  $("off-card").style.display = s.enabled ? "none" : "block";
  $("on-area").style.display = s.enabled ? "block" : "none";
  $("s-address").checked = !!s.require_address;
  $("s-min").value = s.min_order || 0;
  $("s-chat").checked = !!s.chat_orders;
  $("s-notify").checked = !!s.notify_customers;
  $("s-template").value = s.notify_template || "";
  $("s-stock-auto").checked = !!s.stock_auto;
  $("s-low").value = s.low_stock_threshold ?? 0;
  $("s-stock-notify").checked = !!s.stock_notify;
  $("s-cart").checked = !!s.cart_nudge_enabled;
  $("s-cart-hours").value = s.cart_nudge_hours ?? 2;
  $("s-cart-text").value = s.cart_nudge_text || "";
  $("s-follow").checked = !!s.followup_enabled;
  $("s-review-days").value = s.review_days ?? 3;
  $("s-reorder-days").value = s.reorder_days ?? 14;
  $("s-review-text").value = s.review_text || "";
  $("s-reorder-text").value = s.reorder_text || "";
  $("s-follow-template").value = s.followup_template || "";
  $("s-cod").checked = !!s.cod_confirm;
  $("s-remind").checked = !!s.remind_enabled;
  $("s-remind-hours").value = (s.remind_hours || [24, 72]).join(", ");
  const keys = $("s-keys");
  keys.innerHTML = "";
  for (const [k, label] of NOTIFY_KEYS) {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" data-notify="${k}" style="width:auto" /> ${esc(label)}`;
    l.querySelector("input").checked = (s.notify_statuses || []).includes(k);
    keys.appendChild(l);
  }
  $("s-chat-hint").classList.toggle("error-text", !!s.chat_orders && !s.browse_enabled);
  renderBrowse(s);
  if (s.enabled) {
    loadProducts();
    loadPayMethods();
    loadOrders();
  }
}

async function saveSettings(patch, savedMsg) {
  hideError();
  try {
    const s = await apiFetch("/api/commerce-settings", { method: "PATCH", body: patch });
    renderSettings(s);
    if (savedMsg) {
      $("s-saved").style.display = "block";
      setTimeout(() => { $("s-saved").style.display = "none"; }, 2500);
    }
  } catch (err) {
    showError(err.message);
  }
}
$("turn-on").addEventListener("click", () => saveSettings({ enabled: true }));
$("s-save").addEventListener("click", () => saveSettings({ require_address: $("s-address").checked, chat_orders: $("s-chat").checked, notify_customers: $("s-notify").checked, notify_template: $("s-template").value.trim(), stock_auto: $("s-stock-auto").checked, low_stock_threshold: $("s-low").value, stock_notify: $("s-stock-notify").checked, cart_nudge_enabled: $("s-cart").checked, cart_nudge_hours: $("s-cart-hours").value, cart_nudge_text: $("s-cart-text").value, followup_enabled: $("s-follow").checked, review_days: $("s-review-days").value, reorder_days: $("s-reorder-days").value, review_text: $("s-review-text").value, reorder_text: $("s-reorder-text").value, followup_template: $("s-follow-template").value.trim(), cod_confirm: $("s-cod").checked, remind_enabled: $("s-remind").checked, ...($("s-remind-hours").value.trim() ? { remind_hours: $("s-remind-hours").value } : {}), notify_statuses: [...document.querySelectorAll("[data-notify]")].filter((c) => c.checked).map((c) => c.dataset.notify), min_order: Number($("s-min").value) || 0 }, true));
$("s-off").addEventListener("click", () => {
  if (confirm("Turn orders off? Your existing orders are kept, you just cannot add new ones until you turn it on again.")) saveSettings({ enabled: false });
});

async function loadProducts() {
  try {
    const all = await apiFetch("/api/products");
    products = all.filter((p) => p.enabled && p.availability === "available" && Number(p.price) > 0);
    const sel = $("p-sel");
    sel.innerHTML = "";
    if (!products.length) {
      sel.innerHTML = '<option value="">No sellable products (add a price on the Products page)</option>';
      return;
    }
    for (const p of products) {
      const o = document.createElement("option");
      o.value = p.id;
      const stock = p.stock_qty == null ? "" : ` · ${p.stock_qty} in stock`;
      o.textContent = `${p.name} · ${p.currency || "MWK"} ${Number(p.price).toLocaleString("en-GB")}${stock}`;
      sel.appendChild(o);
    }
  } catch (err) {
    showError(err.message);
  }
}

async function loadPayMethods() {
  try {
    const b = await apiFetch("/api/business");
    const list = (b && b.settings && b.settings.payment_methods) || [];
    const dl = $("pay-list");
    dl.innerHTML = "";
    for (const m of list) {
      const o = document.createElement("option");
      o.value = m;
      dl.appendChild(o);
    }
  } catch {
    /* the field still works as free text */
  }
}

// ---- new order form ----
$("c-q").addEventListener("input", () => {
  clearTimeout(customerTimer);
  const q = $("c-q").value.trim();
  if (q.length < 2) { $("c-results").innerHTML = ""; return; }
  customerTimer = setTimeout(async () => {
    try {
      const rows = await apiFetch(`/api/order-customers?q=${encodeURIComponent(q)}`);
      const box = $("c-results");
      box.innerHTML = "";
      if (!rows.length) { box.innerHTML = '<div class="item-meta">No customer found.</div>'; return; }
      for (const r of rows) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "small-btn secondary-btn";
        b.textContent = r.label;
        b.addEventListener("click", () => { customer = { id: r.id, label: r.label }; $("c-q").value = ""; box.innerHTML = ""; renderCustomer(); });
        box.appendChild(b);
      }
    } catch (err) {
      showError(err.message, "new-error");
    }
  }, 300);
});

// F6: "Reorder" on a customer's profile opens this page with ?reorder=<order id>. The items of that
// order go into the New order form at today's prices and stock. Nothing is saved until Create order.
async function applyReorderFromUrl() {
  const from = new URLSearchParams(window.location.search).get("reorder");
  if (!from) return;
  window.history.replaceState(null, "", window.location.pathname);
  try {
    const [plan] = await Promise.all([apiFetch(`/api/orders/reorder?from=${encodeURIComponent(from)}`), loadProducts()]);
    customer = plan.customer;
    lines = plan.items.map((i) => ({ product_id: i.product_id, qty: i.qty }));
    $("o-pay").value = plan.payment_method || "";
    $("o-addr").value = plan.delivery_address || "";
    renderCustomer();
    renderLines();
    let n = $("reorder-note");
    if (!n) {
      n = document.createElement("div");
      n.id = "reorder-note";
      n.className = "item-meta";
      $("c-chosen").insertAdjacentElement("afterend", n);
    }
    const parts = [`Rebuilt from order #${plan.from_order_no} at today's prices and stock. Check it, then press Create order.`];
    const short = plan.items.filter((i) => i.note).map((i) => `${i.name}: ${i.note}`);
    if (short.length) parts.push(`Fewer than before: ${short.join("; ")}.`);
    if (plan.skipped.length) parts.push(`Left out: ${plan.skipped.map((x) => `${x.name} (${x.reason})`).join(", ")}.`);
    if (!plan.items.length) parts.push("Nothing from that order can be sold right now.");
    n.textContent = parts.join(" ");
    $("new-card").open = true;
    $("new-card").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(err.message);
  }
}

function renderCustomer() {
  const el = $("c-chosen");
  el.style.display = customer ? "block" : "none";
  el.textContent = customer ? `For: ${customer.label}` : "";
}

$("p-add").addEventListener("click", () => {
  const id = $("p-sel").value;
  const qty = Math.floor(Number($("p-qty").value));
  if (!id || !(qty >= 1)) return;
  const have = lines.find((l) => l.product_id === id);
  if (have) have.qty += qty;
  else lines.push({ product_id: id, qty });
  $("p-qty").value = 1;
  renderLines();
});

function renderLines() {
  const box = $("lines");
  box.innerHTML = "";
  let sum = 0;
  let cur = "MWK";
  for (const l of lines) {
    const p = products.find((x) => x.id === l.product_id);
    if (!p) continue;
    cur = p.currency || "MWK";
    sum += Math.round(Number(p.price) * 100) * l.qty;
    const row = document.createElement("div");
    row.className = "ord-line-row";
    row.innerHTML = `<span class="t">${esc(p.name)}</span>`;
    const qty = document.createElement("input");
    qty.type = "number"; qty.min = "1"; qty.step = "1"; qty.value = l.qty;
    qty.addEventListener("change", () => { l.qty = Math.max(1, Math.floor(Number(qty.value)) || 1); renderLines(); });
    const rm = document.createElement("button");
    rm.type = "button"; rm.className = "small-btn danger-btn"; rm.textContent = "Remove";
    rm.addEventListener("click", () => { lines = lines.filter((x) => x !== l); renderLines(); });
    row.append(qty, rm);
    box.appendChild(row);
  }
  const t = $("total");
  t.style.display = lines.length ? "block" : "none";
  t.textContent = lines.length ? `Total: ${cur} ${(sum / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })} (the final price is set when you create the order)` : "";
}

$("o-create").addEventListener("click", async () => {
  hideError("new-error");
  if (!customer) return showError("Pick the customer first.", "new-error");
  if (!lines.length) return showError("Add at least one item.", "new-error");
  $("o-create").disabled = true;
  try {
    const o = await apiFetch("/api/orders", {
      method: "POST",
      body: { customer_id: customer.id, items: lines, payment_method: $("o-pay").value, delivery_address: $("o-addr").value, note: $("o-note").value },
    });
    lines = []; customer = null;
    if ($("reorder-note")) $("reorder-note").textContent = "";
    $("o-pay").value = ""; $("o-addr").value = ""; $("o-note").value = "";
    renderCustomer(); renderLines();
    $("new-card").open = false;
    openId = o.id;
    await Promise.all([loadOrders(), loadProducts()]);
  } catch (err) {
    showError(err.message, "new-error");
  } finally {
    $("o-create").disabled = false;
  }
});

// ---- list ----
$("filter").addEventListener("change", loadOrders);
$("assigned").addEventListener("change", loadOrders);
$("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadOrders, 350); });

async function loadOrders() {
  hideError();
  try {
    const qs = new URLSearchParams();
    const f = $("filter").value;
    if (f) qs.set("status", f);
    const q = $("search").value.trim();
    if (q) qs.set("q", q);
    if (role !== "agent" && $("assigned").value) qs.set("assigned", $("assigned").value);
    const rows = await apiFetch(`/api/orders?${qs.toString()}`);
    renderList(rows);
  } catch (err) {
    showError(err.message);
  }
}

function renderList(rows) {
  const list = $("order-list");
  list.innerHTML = "";
  $("empty-state").style.display = rows.length ? "none" : "block";
  for (const o of rows) {
    const card = document.createElement("div");
    card.className = "item-card ord-card";
    card.innerHTML = `
      <div class="item-body">
        <div class="item-title">#${esc(o.order_no)} <span class="ord-status ${esc(o.status)}">${esc(LABEL[o.status] || o.status)}</span>
          <span class="ord-pay ${esc(o.payment_status)}">${esc(PAY[o.payment_status] || o.payment_status)}</span></div>
        <div class="item-meta">${esc(o.customer_name || "Customer")} · ${esc(o.item_count)} item${o.item_count === 1 ? "" : "s"} · ${money(o.total, o.currency)}</div>
        <div class="item-meta">${esc(when(o.created_at))}${o.assigned_name ? " · " + esc(o.assigned_name) : ""}</div>
        <div class="ord-detail" style="display:none"></div>
      </div>`;
    const detail = card.querySelector(".ord-detail");
    card.addEventListener("click", (e) => {
      if (detail.contains(e.target)) return;
      toggle(o.id, detail);
    });
    list.appendChild(card);
    if (openId === o.id) toggle(o.id, detail, true);
  }
}

async function toggle(id, el, forceOpen = false) {
  if (!forceOpen && el.style.display === "block") { el.style.display = "none"; openId = null; return; }
  openId = id;
  el.style.display = "block";
  el.innerHTML = '<div class="item-meta">Loading...</div>';
  try {
    renderDetail(el, await apiFetch(`/api/orders/${id}`));
  } catch (err) {
    el.innerHTML = `<div class="error-text visible">${esc(err.message)}</div>`;
  }
}

function renderDetail(el, o) {
  const rows = o.items.map((i) => `<tr><td>${esc(i.name)}${i.sku ? ` <span class="item-meta">(${esc(i.sku)})</span>` : ""}<br><span class="item-meta">${esc(i.qty)} × ${money(i.unit_price, o.currency)}</span></td><td class="n">${money(i.line_total, o.currency)}</td></tr>`).join("");
  const events = o.events.map((e) => {
    let what = "";
    if (e.kind === "created") what = e.detail || "Order created";
    else if (e.kind === "status") what = `${LABEL[e.from_value] || e.from_value} → ${LABEL[e.to_value] || e.to_value}`;
    else if (e.kind === "payment") what = e.from_value === e.to_value ? e.detail : `Payment: ${PAY[e.from_value] || e.from_value} → ${PAY[e.to_value] || e.to_value}${e.detail ? " (" + e.detail + ")" : ""}`;
    else if (e.kind === "tracking") what = `Tracking: ${e.detail}`;
    else if (e.kind === "notify") what = e.detail;
    else if (e.kind === "assigned") what = e.detail;
    else what = e.detail || e.kind;
    return `<li>${esc(what)} · ${esc(e.actor || "")} · ${esc(when(e.created_at))}</li>`;
  }).join("");
  el.innerHTML = `
    <table class="ord-lines">${rows}<tr class="total"><td>Total</td><td class="n">${money(o.total, o.currency)}</td></tr></table>
    <div class="item-meta" style="margin-top:8px">${esc(o.customer_name)}${o.customer_phone ? " · +" + esc(o.customer_phone) : ""}</div>
    ${o.delivery_address ? `<div class="item-meta">Deliver to: ${esc(o.delivery_address).replace(/\n/g, "<br>")}</div>` : ""}
    ${o.payment_method ? `<div class="item-meta">Payment method: ${esc(o.payment_method)}</div>` : ""}
    ${o.payment_reference ? `<div class="item-meta">Payment reference: <strong>${esc(o.payment_reference)}</strong>${o.paid_at ? " · paid " + esc(when(o.paid_at)) : ""}</div>` : ""}
    ${o.payment_status === "cod" && o.cod_asked_at && !o.cod_confirmed_at ? `<div class="item-meta"><strong>Waiting for the customer to reply YES</strong> to the cash on delivery question. <button type="button" class="small-btn secondary-btn" data-role="cod-ok">Customer confirmed</button></div>` : ""}
    ${o.cod_confirmed_at ? `<div class="item-meta">Cash on delivery confirmed by the customer ${esc(when(o.cod_confirmed_at))}</div>` : ""}
    ${Number(o.reminders_sent) > 0 && Number(o.reminders_sent) < 100 ? `<div class="item-meta">Payment reminders sent: ${esc(o.reminders_sent)}</div>` : ""}
    ${o.source === "chat" || o.source === "catalogue" ? `<div class="item-meta">Placed by the customer ${o.source === "catalogue" ? "from the catalogue cart" : "in chat"} (${esc(o.channel)})</div>` : ""}
    <div class="item-meta">Assigned to: <strong>${esc(o.assigned_name || "nobody yet")}</strong></div>
    ${role !== "agent" ? '<div class="ord-actions"><select data-role="assignee"></select><button type="button" class="small-btn secondary-btn" data-role="assign">Assign</button></div>' : ""}
    <label style="margin-top:10px">Note</label>
    <textarea rows="2" maxlength="500" data-role="note">${esc(o.note)}</textarea>
    <div class="ord-actions"><button type="button" class="small-btn secondary-btn" data-role="save-note">Save note</button></div>
    <div class="ord-actions" data-role="steps"></div>
    <div class="ord-actions" data-role="pay"></div>
    ${o.can_pay_link ? '<div class="ord-actions"><button type="button" class="small-btn secondary-btn" data-role="paylink">Send payment link</button></div><div class="item-meta" data-role="linkout"></div>' : ""}
    <label style="margin-top:10px">Payment reference (the mobile money or bank transaction reference; never a card, phone or account number)</label>
    <input type="text" maxlength="80" data-role="ref" value="${esc(o.payment_reference)}" />
    <div class="ord-actions"><button type="button" class="small-btn secondary-btn" data-role="save-ref">Save reference</button></div>
    <label style="margin-top:10px">Tracking note (courier, rider, number)</label>
    <input type="text" maxlength="300" data-role="track" value="${esc(o.tracking_note)}" />
    <div class="ord-actions"><button type="button" class="small-btn secondary-btn" data-role="save-track">Save tracking note</button>
      ${o.conversation_id ? `<a class="small-btn secondary-btn" href="conversation.html?id=${encodeURIComponent(o.conversation_id)}">Open chat</a>` : ""}</div>
    <ul class="ord-events">${events}</ul>
    <div class="item-meta" data-role="notice"></div>
    <div class="error-text" data-role="err"></div>`;

  const err = el.querySelector('[data-role="err"]');
  const send = async (body) => {
    err.classList.remove("visible");
    try {
      const updated = await apiFetch(`/api/orders/${o.id}`, { method: "PATCH", body });
      renderDetail(el, updated);
      if (updated.notice) el.querySelector('[data-role="notice"]').textContent = updated.notice;
      loadOrders();
      if (body.status === "cancelled") loadProducts();
    } catch (e) {
      err.textContent = e.message;
      err.classList.add("visible");
    }
  };
  const steps = el.querySelector('[data-role="steps"]');
  for (const s of o.next_statuses) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = s === "cancelled" ? "small-btn danger-btn" : "small-btn secondary-btn";
    b.textContent = STEP_BTN[s] || s;
    b.addEventListener("click", () => {
      if (s === "cancelled" && !confirm(`Cancel order #${o.order_no}? Stock goes back on the shelf.`)) return;
      send({ status: s });
    });
    steps.appendChild(b);
  }
  if (o.status !== "cancelled") {
    const pay = el.querySelector('[data-role="pay"]');
    for (const p of ["paid", "unpaid", "cod", ...(role !== "agent" && o.payment_status === "paid" ? ["refunded"] : [])]) {
      if (p === o.payment_status) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small-btn secondary-btn";
      b.textContent = p === "paid" ? "Mark paid" : p === "unpaid" ? "Mark unpaid" : p === "refunded" ? "Mark refunded" : "Cash on delivery";
      b.addEventListener("click", () => {
        if (p === "refunded" && !confirm(`Mark order #${o.order_no} as refunded? Only do this after you have given the money back.`)) return;
        const ref = el.querySelector('[data-role="ref"]').value.trim();
        send(p === "paid" && ref ? { payment_status: p, payment_reference: ref } : { payment_status: p });
      });
      pay.appendChild(b);
    }
  }
  const pl = el.querySelector('[data-role="paylink"]');
  if (pl) pl.addEventListener("click", async () => {
    err.classList.remove("visible");
    pl.disabled = true;
    try {
      const r = await apiFetch(`/api/orders/${o.id}/payment-link`, { method: "POST" });
      renderDetail(el, r);
      el.querySelector('[data-role="notice"]').textContent = r.notice || "";
      // Not sent (window closed, no template): staff can copy the link and send it themselves.
      if (!r.told && r.url) {
        const out = el.querySelector('[data-role="linkout"]');
        if (out) out.innerHTML = `Link: <input type="text" readonly value="${esc(r.url)}" />`;
      }
      loadOrders();
    } catch (e) {
      pl.disabled = false;
      err.textContent = e.message;
      err.classList.add("visible");
    }
  });
  el.querySelector('[data-role="save-ref"]').addEventListener("click", () => send({ payment_reference: el.querySelector('[data-role="ref"]').value }));
  const codOk = el.querySelector('[data-role="cod-ok"]');
  if (codOk) codOk.addEventListener("click", () => { if (confirm("Record that the customer confirmed this cash on delivery order?")) send({ cod_confirmed: true }); });
  el.querySelector('[data-role="save-note"]').addEventListener("click", () => send({ note: el.querySelector('[data-role="note"]').value }));
  const sel = el.querySelector('[data-role="assignee"]');
  if (sel) {
    loadTeam().then((members) => {
      sel.innerHTML = '<option value="">Nobody</option>';
      for (const m of members) {
        const op = document.createElement("option");
        op.value = m.uid;
        op.textContent = m.label;
        if (m.uid === o.assigned_to) op.selected = true;
        sel.appendChild(op);
      }
    });
    el.querySelector('[data-role="assign"]').addEventListener("click", () => send({ assigned_to: sel.value || null }));
  }
  el.querySelector('[data-role="save-track"]').addEventListener("click", () => send({ tracking_note: el.querySelector('[data-role="track"]').value }));
}

// I5b: CSV downloads. The server builds the file, the BOM is added here for Excel.
async function downloadExport(what, button) {
  const out = $("export-status");
  button.disabled = true;
  out.textContent = "Preparing...";
  try {
    const d = await apiFetch(`/api/orders/export?what=${what}`);
    const url = URL.createObjectURL(new Blob(["\uFEFF", d.csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = d.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    out.textContent = `Downloaded ${d.count} ${what === "lines" ? "order lines" : "orders"}.${d.truncated ? " Only the newest are included." : ""}`;
  } catch (err) {
    out.textContent = err.message;
  }
  button.disabled = false;
}
$("export-orders").addEventListener("click", (e) => downloadExport("orders", e.currentTarget));
$("export-lines").addEventListener("click", (e) => downloadExport("lines", e.currentTarget));
