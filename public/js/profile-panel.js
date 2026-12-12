import { apiFetch } from "./api.js";

// E5: "Profile and channels" on the conversation page (owner and manager). Shows every channel
// this person uses, all their chats, people who may be the same person, a search to merge by
// hand, merge history with Undo, and one timeline across channels. Loads only when opened.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
let mounted = false;

export function initProfilePanel({ customerId, conversationId, role, anchor }) {
  if (mounted || !customerId || role === "agent" || !anchor) return;
  mounted = true;
  const box = document.createElement("details");
  box.className = "form-card";
  box.style.margin = "10px 0";
  box.innerHTML = `<summary style="cursor:pointer;font-weight:600">Profile and channels</summary><div id="pp-body" class="set-hint" style="margin-top:10px">Loading...</div>`;
  anchor.insertAdjacentElement("afterend", box);
  let loaded = false;
  box.addEventListener("toggle", () => {
    if (box.open && !loaded) {
      loaded = true;
      load();
    }
  });

  const body = () => box.querySelector("#pp-body");

  async function load() {
    try {
      // F6: the purchases come with the profile; if they fail or orders are off, the profile still shows as before
      const [p, buy] = await Promise.all([apiFetch(`/api/customers/${customerId}/profile`), apiFetch(`/api/customers/${customerId}/purchases`).catch(() => null)]);
      render(p, buy);
    } catch (err) {
      body().textContent = err.message;
    }
  }

  const money = (n, cur) => `${esc(cur || "MWK")} ${Number(n || 0).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`;
  const STATUS = { placed: "New", confirmed: "Confirmed", packed: "Packed", out_for_delivery: "Out for delivery", delivered: "Delivered", cancelled: "Cancelled" };
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "Africa/Blantyre", dateStyle: "medium" }) : "");

  // F6: what this person bought (all their merged profiles together). Nothing is shown with orders off.
  function purchasesHtml(b) {
    if (!b || !b.enabled) return "";
    const head = b.orders
      ? `${b.orders} order${b.orders === 1 ? "" : "s"} · spent ${b.spent.map((s) => money(s.amount, s.currency)).join(" + ")} · last order ${esc(day(b.last_order_at))}${b.open ? ` · ${b.open} open` : ""}`
      : "No orders yet.";
    const rows = (b.recent || [])
      .map(
        (o) =>
          `<div class="pp-row" style="display:flex;gap:8px;align-items:center;margin:4px 0"><span style="flex:1">#${esc(o.order_no)} · ${esc(STATUS[o.status] || o.status)} · ${money(o.total, o.currency)} · ${esc(day(o.created_at))}<br><span style="color:#5b6767">${esc(o.items)}</span></span><a class="small-btn secondary-btn" href="orders.html?reorder=${esc(o.id)}">Reorder</a></div>`
      )
      .join("");
    return `<div style="margin:8px 0"><strong>Purchases</strong><div>${head}</div>${rows}${rows ? '<div>Reorder opens a new order with the same items at today\'s prices. You check it before it is created.</div>' : ""}</div>`;
  }

  // I4c: orders and payments another system reported. Record only, not BizMate orders.
  function eventsHtml(list) {
    if (!list || !list.length) return "";
    const rows = list
      .map(
        (e) =>
          `<div style="margin:4px 0">${e.kind === "payment" ? "Payment" : "Order"} ${esc(e.reference)}${e.status ? ` · ${esc(e.status)}` : ""}${e.amount !== null && e.amount !== undefined ? ` · ${money(e.amount, e.currency)}` : ""} · ${esc(when(e.created_at))}${e.note ? `<br><span style="color:#5b6767">${esc(e.note)}</span>` : ""}</div>`
      )
      .join("");
    return `<div style="margin:8px 0"><strong>From other systems</strong>${rows}</div>`;
  }

  function render(p, buy) {
    if (p.merged_into) {
      body().innerHTML = `This profile was merged into another one. <a href="conversations.html">Back to Conversations</a>`;
      return;
    }
    const chats = p.chats
      .map(
        (c) =>
          `<div><a href="conversation.html?id=${esc(c.id)}">${esc(c.channel_label)}</a>${c.id === conversationId ? " (this chat)" : ""} · ${esc(c.status)} · ${esc(when(c.last_message_at))}<br><span style="color:#5b6767">${esc(c.preview || "")}</span></div>`
      )
      .join("");
    const sugg = p.suggestions
      .map((s) => `<div class="pp-row" style="display:flex;gap:8px;align-items:center;margin:4px 0"><span style="flex:1">${esc(s.label)}</span><button type="button" class="small-btn secondary-btn" data-merge="${esc(s.id)}" data-label="${esc(s.label)}">Merge</button></div>`)
      .join("");
    const hist = p.merges
      .map((m) => {
        const what = m.role === "kept" ? `Merged in ${esc(m.other_label)}` : `Was merged into another profile`;
        const undo = !m.undone && m.role === "kept" ? ` <button type="button" class="small-btn danger-btn" data-undo="${esc(m.id)}">Undo</button>` : m.undone ? " (undone)" : "";
        return `<div>${what} · ${esc(when(m.created_at))}${m.method === "auto_telegram_contact" ? " · automatic, verified by Telegram" : ""}${undo}</div>`;
      })
      .join("");
    body().innerHTML = `
      <div><strong>${esc(p.label)}</strong></div>
      ${purchasesHtml(buy)}
      ${eventsHtml(p.events)}
      <div style="margin:6px 0"><strong>Channels:</strong> ${p.channels.map((c) => `${esc(c.label)} (${esc(c.detail)})`).join(", ") || "none"}</div>
      <div style="margin:8px 0"><strong>Chats</strong>${chats || "<div>None</div>"}</div>
      ${sugg ? `<div style="margin:8px 0"><strong>Possibly the same person</strong>${sugg}<div>They gave the same phone number or email. Check before merging.</div></div>` : ""}
      <div style="margin:8px 0"><strong>Merge with another profile</strong>
        <div style="display:flex;gap:8px;margin-top:4px"><input id="pp-q" type="text" placeholder="Name, phone or email" maxlength="60" style="flex:1" /><button type="button" id="pp-find" class="small-btn secondary-btn">Find</button></div>
        <div id="pp-results"></div>
      </div>
      ${hist ? `<div style="margin:8px 0"><strong>Merge history</strong>${hist}</div>` : ""}
      <div style="margin:8px 0"><button type="button" id="pp-timeline" class="small-btn secondary-btn">Show everything in one timeline</button><div id="pp-tl"></div></div>`;

    body().querySelectorAll("[data-merge]").forEach((b) => b.addEventListener("click", () => doMerge(b.dataset.merge, b.dataset.label)));
    body().querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => doUndo(b.dataset.undo)));
    body().querySelector("#pp-find").addEventListener("click", find);
    body().querySelector("#pp-q").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });
    body().querySelector("#pp-timeline").addEventListener("click", timeline);
  }

  async function find() {
    const out = body().querySelector("#pp-results");
    const q = body().querySelector("#pp-q").value.trim();
    out.textContent = "Searching...";
    try {
      const rows = await apiFetch(`/api/customers/${customerId}/search?q=${encodeURIComponent(q)}`);
      out.innerHTML = rows.length
        ? rows.map((s) => `<div class="pp-row" style="display:flex;gap:8px;align-items:center;margin:4px 0"><span style="flex:1">${esc(s.label)}</span><button type="button" class="small-btn secondary-btn" data-merge="${esc(s.id)}" data-label="${esc(s.label)}">Merge</button></div>`).join("")
        : "No one found. Type at least 2 characters.";
      out.querySelectorAll("[data-merge]").forEach((b) => b.addEventListener("click", () => doMerge(b.dataset.merge, b.dataset.label)));
    } catch (err) {
      out.textContent = err.message;
    }
  }

  async function doMerge(otherId, label) {
    if (!confirm(`Merge "${label}" into this profile?\n\nThey become one person with all their chats and channels together. Nothing is deleted and you can undo it from here.`)) return;
    try {
      await apiFetch(`/api/customers/${customerId}/merge`, { method: "POST", body: { other_id: otherId, confirm: true } });
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  async function doUndo(mergeId) {
    if (!confirm("Undo this merge? The two profiles go back to how they were before.")) return;
    try {
      await apiFetch(`/api/customer-merges/${mergeId}/undo`, { method: "POST", body: { confirm: true } });
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  async function timeline() {
    const out = body().querySelector("#pp-tl");
    out.textContent = "Loading...";
    try {
      const rows = await apiFetch(`/api/customers/${customerId}/timeline?limit=60`);
      out.innerHTML = rows.length
        ? rows.map((m) => `<div style="margin:3px 0"><span class="tag-chip">${esc(m.channel_label)}</span> <strong>${m.sender === "customer" ? "Customer" : m.sender === "assistant" ? "Assistant" : "Team"}</strong> · ${esc(when(m.created_at))}<br>${esc(m.text)}</div>`).join("")
        : "No messages yet.";
    } catch (err) {
      out.textContent = err.message;
    }
  }
}
