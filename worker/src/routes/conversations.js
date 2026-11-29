import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { selectOne, selectMany, insertOne, updateOne } from "../lib/db.js";
import { sendWhatsAppMessage } from "../lib/whatsapp.js";
import { json, HttpError } from "../lib/http.js";

const MAX_OWNER_MESSAGE_CHARS = 4096; // WhatsApp's own text limit
const DUPLICATE_WINDOW_MS = 5000; // identical owner text within this window = double-tap/retry

// GET /api/conversations
export async function listConversations(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const conversations = await selectMany(
    env,
    "conversations",
    { business_id: businessId },
    { order: "last_message_at.desc" }
  );

  // Small dataset at MVP scale — fetch each customer individually rather
  // than adding join support to the db wrapper.
  const withCustomers = await Promise.all(
    conversations.map(async (c) => ({
      ...c,
      customer: await selectOne(env, "customers", { id: c.customer_id, business_id: businessId }),
    }))
  );
  return json(withCustomers);
}

// GET /api/conversations/:id
export async function getConversation(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const conversation = await selectOne(env, "conversations", { id: params.id, business_id: businessId });
  if (!conversation) throw new HttpError("Conversation not found", 404);

  const [customer, messages] = await Promise.all([
    selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId }),
    selectMany(env, "messages", { conversation_id: params.id, business_id: businessId }, { order: "created_at.asc" }),
  ]);

  return json({ ...conversation, customer, messages });
}

// PATCH /api/conversations/:id   { status: "assistant" | "human" | "closed" }
// This IS the human handoff mechanism — "human" means the owner has taken
// over and the assistant must stay silent (enforced in simulate.js /
// the Phase 5 webhook) until this is set back to "assistant".
export async function updateConversationStatus(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const existing = await selectOne(env, "conversations", { id: params.id, business_id: businessId });
  if (!existing) throw new HttpError("Conversation not found", 404);

  const body = await request.json().catch(() => ({}));
  if (!["assistant", "human", "closed"].includes(body.status)) {
    throw new HttpError("status must be 'assistant', 'human', or 'closed'", 422);
  }

  const updated = await updateOne(env, "conversations", { id: params.id, business_id: businessId }, { status: body.status });
  return json(updated);
}

// POST /api/conversations/:id/messages   { text }
// The owner replying directly while they've taken a conversation over.
export async function sendOwnerMessage(request, env, params) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);

  const conversation = await selectOne(env, "conversations", { id: params.id, business_id: businessId });
  if (!conversation) throw new HttpError("Conversation not found", 404);

  const body = await request.json().catch(() => ({}));
  if (typeof body.text !== "string" || !body.text.trim()) throw new HttpError("text is required", 422);

  const text = body.text.trim();
  if (text.length > MAX_OWNER_MESSAGE_CHARS) {
    throw new HttpError(`text is too long (max ${MAX_OWNER_MESSAGE_CHARS} characters)`, 422);
  }

  // Double-tap / retry guard: an identical owner message in the last few
  // seconds is returned as-is instead of being sent again.
  const recent = await selectMany(
    env,
    "messages",
    { conversation_id: params.id, business_id: businessId, sender: "owner" },
    { order: "created_at.desc", limit: 1 }
  );
  const last = recent[0];
  if (last && last.text === text && Date.now() - new Date(last.created_at).getTime() < DUPLICATE_WINDOW_MS) {
    return json(last, 200);
  }

  // Deliver over WhatsApp first; only store the reply if Meta accepts it, so
  // the dashboard never shows a message as sent when it wasn't. Skipped when
  // this business has no connected WhatsApp account (nothing to send through).
  const [customer, account] = await Promise.all([
    selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId }),
    selectOne(env, "whatsapp_accounts", { business_id: businessId }),
  ]);
  let sent = false;
  if (customer && account?.status === "connected") {
    try {
      await sendWhatsAppMessage(env, {
        to: customer.whatsapp_number,
        text,
        phoneNumberId: account.phone_number_id,
      });
      sent = true;
    } catch (err) {
      console.error("owner message send failed", err);
      throw new HttpError(
        "Could not send via WhatsApp. Free-form replies only work within 24 hours of the customer's last message.",
        502
      );
    }
  }

  let message;
  try {
    message = await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: params.id,
      sender: "owner",
      text,
    });
  } catch (err) {
    if (sent) {
      // Delivered but not recorded: tell the owner NOT to resend.
      console.error("owner message sent but not saved", { businessId, conversationId: params.id }, err);
      throw new HttpError("Sent to WhatsApp, but saving it failed. Do not send it again.", 502);
    }
    throw err;
  }

  try {
    await updateOne(env, "conversations", { id: params.id, business_id: businessId }, {
      last_message_preview: text.slice(0, 200),
      last_message_at: new Date().toISOString(),
    });
  } catch (err) {
    // The message itself is stored; a stale preview isn't worth failing the request.
    console.error("conversation preview update failed", err);
  }

  return json(message, 201);
}
