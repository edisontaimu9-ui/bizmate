import { selectOne, selectMany, updateOne } from "./db.js";
import { pushProblem } from "./webpush.js";

const RANK = { sent: 1, delivered: 2, read: 3 };
const REPLY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

// Meta status webhook (sent / delivered / read / failed) -> template_sends row,
// matched by message id. Statuses can arrive out of order, so delivery only
// moves forward. Never throws: the webhook must keep returning 200.
export async function recordTemplateStatus(env, st) {
  try {
    const wamid = st && typeof st.id === "string" ? st.id : "";
    const status = String((st && st.status) || "");
    if (!wamid || !["sent", "delivered", "read", "failed"].includes(status)) return;

    const rows = await selectMany(env, "template_sends", { wamid }, { limit: 1 });
    const row = rows[0];
    if (!row) return; // not a template send from this page

    const ts = Number(st.timestamp);
    const when = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : new Date().toISOString();
    const patch = {};

    if (status === "failed") {
      if ((RANK[row.delivery_status] || 0) >= RANK.delivered) return; // already delivered: ignore a late failure
      const e = Array.isArray(st.errors) && st.errors[0] ? st.errors[0] : {};
      const text = [e.title || e.message || "", e.code ? `(code ${e.code})` : ""].join(" ").trim() || "Delivery failed";
      patch.status = "failed";
      patch.delivery_status = "failed";
      patch.error = `Delivery failed: ${text}`.slice(0, 500);
    } else {
      if ((RANK[status] || 0) > (RANK[row.delivery_status] || 0)) patch.delivery_status = status;
      const col = status + "_at";
      if (!row[col]) patch[col] = when;
    }

    if (st.pricing && typeof st.pricing.billable === "boolean") {
      patch.billable = st.pricing.billable;
      if (typeof st.pricing.category === "string") patch.pricing_category = st.pricing.category.slice(0, 40);
    }

    if (Object.keys(patch).length === 0) return;
    await updateOne(env, "template_sends", { id: row.id }, patch);
    // A new delivery failure (Meta reports it after accepting the send): tell the
    // owner once. A repeated failed webhook for the same message does not push again.
    if (patch.delivery_status === "failed" && row.delivery_status !== "failed") {
      await pushProblem(
        env,
        row.business_id,
        "send",
        `Template "${row.template_name || "message"}" could not be delivered. See Problems in the bell.`,
        "/pages/templates.html"
      ); // never throws
    }
  } catch (err) {
    console.error("recordTemplateStatus failed", err instanceof Error ? err.message : String(err));
  }
}

// An inbound message marks a send as replied. If it names the message it
// answers (button tap or swipe-reply), that exact send is marked. Otherwise a
// contact who was sent something in the last 3 days gets their latest send
// marked: a time-window match, not proof the message answers it. Never throws.
export async function markTemplateReply(env, businessId, whatsappNumber, contextWamid) {
  try {
    const number = String(whatsappNumber || "");
    if (!number) return;
    // A button tap, or a swipe-reply to one of our messages, carries the id of
    // the message it answers. That is an exact match, no time window guess.
    const ctx = typeof contextWamid === "string" ? contextWamid.trim() : "";
    if (ctx) {
      const hit = await selectMany(env, "template_sends", { business_id: businessId, wamid: ctx }, { limit: 1 });
      if (hit[0]) {
        if (!hit[0].replied_at) await updateOne(env, "template_sends", { id: hit[0].id }, { replied_at: new Date().toISOString() });
        return;
      }
    }
    const customer = await selectOne(env, "customers", { business_id: businessId, whatsapp_number: number });
    if (!customer) return;
    const rows = await selectMany(env, "template_sends", { business_id: businessId, customer_id: customer.id },
      { order: "created_at.desc", limit: 1 });
    const row = rows[0];
    if (!row || row.replied_at || row.status === "failed" || row.status === "pending") return;
    if (Date.now() - new Date(row.created_at).getTime() > REPLY_WINDOW_MS) return;
    await updateOne(env, "template_sends", { id: row.id }, { replied_at: new Date().toISOString() });
  } catch (err) {
    console.error("markTemplateReply failed", err instanceof Error ? err.message : String(err));
  }
}
