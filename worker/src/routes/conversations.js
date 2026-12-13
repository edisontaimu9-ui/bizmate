import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, ANY_ROLE } from "../middleware/requireBusiness.js";
import { selectOne, selectMany, insertOne, updateOne, query } from "../lib/db.js";
import { sendingNumberFor, defaultNumberForBusiness } from "../lib/numberLookup.js";
import { listInboxNumbers } from "../lib/inboxNumbers.js";
import { parseConversationFilters, buildConversationQuery } from "../lib/conversationSearch.js";
import { ownerMediaKind, ownerMediaRule, cleanFileName } from "../lib/chatMedia.js";
import { getChannel, channelOf, recipientFor, sendFailMessage, needsWhatsAppNumber } from "../lib/channels/index.js";
import { listInboxChannels } from "../lib/inboxChannels.js";
import { isOwnedFileUrl } from "../lib/storage.js";
import { json, HttpError } from "../lib/http.js";
import { agentCoverage } from "../lib/numberAccess.js";
import { loadVisibleConversation, assignConversation, claimIfUnassigned, inboxCounts, personName } from "../lib/assignment.js";
import { customerForViewer, messageForViewer } from "../lib/phoneMask.js";
import { noteEvent } from "../lib/events.js";

// Who is calling and what they may do. business_id and role both come from the
// membership row, never from the client.
async function actorFrom(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, ANY_ROLE);
  return { uid, role: m.role, businessId: m.businessId };
}

const MAX_OWNER_MESSAGE_CHARS = 4096; // WhatsApp's own text limit
const DUPLICATE_WINDOW_MS = 5000; // identical owner text within this window = double-tap/retry

// GET /api/conversations?q=&status=&intent=&tag=&limit=
// One joined query (was one query per customer). Without filters it returns the
// same list as before, newest first, capped at 500.
// Owner and manager see every chat. An agent sees chats assigned to them and chats nobody has picked up.
// Also ?view=all|mine|unassigned and ?assignee=<uid> (owner and manager).
export async function listConversations(request, env) {
  const a = await actorFrom(request, env);
  const filters = parseConversationFilters(new URL(request.url).searchParams);
  const cov = a.role === "agent" ? await agentCoverage(env, a.businessId, a.uid) : null;
  const { text, values } = buildConversationQuery(a.businessId, filters, { uid: a.uid, role: a.role, cov });
  const rows = await query(env, text, values);
  // Agents get the customer with the number masked (C8).
  return json(a.role === "agent" ? rows.map((r) => ({ ...r, customer: customerForViewer(r.customer, a.role) })) : rows);
}

// GET /api/conversations/numbers -> [{ id, label, is_default }] (connected numbers of this business)
export async function inboxNumbers(request, env) {
  const a = await actorFrom(request, env);
  const all = await listInboxNumbers(env, a.businessId);
  // D3: a limited agent only gets the numbers they cover (fewer than 2 hides the filter).
  if (a.role !== "agent") return json(all);
  const cov = await agentCoverage(env, a.businessId, a.uid);
  return json(cov && cov.ids ? all.filter((n) => cov.ids.includes(String(n.id))) : all);
}

// GET /api/conversations/channels -> [{ id, label }] (channels this business has chats on; fewer than 2 hides the filter)
export async function inboxChannels(request, env) {
  const a = await actorFrom(request, env);
  const all = await listInboxChannels(env, a.businessId);
  // E10: a limited agent only gets the channels they cover.
  if (a.role !== "agent") return json(all);
  const cov = await agentCoverage(env, a.businessId, a.uid);
  return json(cov && cov.channels ? all.filter((c) => cov.channels.includes(c.id)) : all);
}

// GET /api/conversations/counts -> { mine, unassigned, all, you } (open chats; an agent's "all" is only what they can see)
export async function conversationCounts(request, env) {
  const a = await actorFrom(request, env);
  return json({ ...(await inboxCounts(env, a.businessId, a.role, a.uid)), you: { uid: a.uid, role: a.role } });
}

// GET /api/conversations/:id
export async function getConversation(request, env, params) {
  const a = await actorFrom(request, env);
  const businessId = a.businessId;
  const conversation = await loadVisibleConversation(env, a, params.id);

  const [customer, rows, assignee] = await Promise.all([
    selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId }),
    // Who sent each staff reply: sent_by is the member's uid, the name comes from users.
    query(
      env,
      `select m.*, u.display_name as sender_display, u.email as sender_email
         from messages m left join users u on u.id = m.sent_by
        where m.conversation_id = $1 and m.business_id = $2 order by m.created_at asc`,
      [params.id, businessId]
    ),
    conversation.assigned_to ? selectOne(env, "users", { id: conversation.assigned_to }) : Promise.resolve(null),
  ]);

  const messages = rows.map(({ sender_display, sender_email, ...m }) => ({
    ...messageForViewer(m, a.role),
    sent_by_name: m.sent_by ? personName(sender_display, sender_email) : null,
  }));
  return json({
    ...conversation,
    customer: customerForViewer(customer, a.role),
    messages,
    assigned_name: assignee ? personName(assignee.display_name, assignee.email) : null,
    you: { uid: a.uid, role: a.role },
  });
}

// PATCH /api/conversations/:id/assignment   { assigned_to: "<member uid>" | null }
// Owner and manager: assign to any team member or unassign. Agent: claim an
// unassigned chat for themselves, or release their own.
export async function updateConversationAssignment(request, env, params) {
  const a = await actorFrom(request, env);
  const body = await request.json().catch(() => ({}));
  if (!Object.prototype.hasOwnProperty.call(body, "assigned_to")) {
    throw new HttpError("assigned_to is required (a team member id, or null to unassign)", 422);
  }
  if (body.assigned_to !== null && typeof body.assigned_to !== "string") {
    throw new HttpError("assigned_to must be a team member id or null", 422);
  }
  const updated = await assignConversation(env, a, params.id, body.assigned_to);
  return json(updated);
}

// PATCH /api/conversations/:id   { status: "assistant" | "human" | "closed" }
// This IS the human handoff mechanism — "human" means the owner has taken
// over and the assistant must stay silent (enforced in simulate.js /
// the Phase 5 webhook) until this is set back to "assistant".
export async function updateConversationStatus(request, env, params) {
  const a = await actorFrom(request, env);
  const businessId = a.businessId;
  const existing = await loadVisibleConversation(env, a, params.id);

  const body = await request.json().catch(() => ({}));
  if (!["assistant", "human", "closed"].includes(body.status)) {
    throw new HttpError("status must be 'assistant', 'human', or 'closed'", 422);
  }

  // Reopening a closed chat (C9). A customer can have only one open chat per number, so if they wrote
  // again and got a new one, say so instead of failing. The chat comes back as "assistant"
  // first; "human" then goes through the normal take-over steps below.
  let current = existing;
  if (existing.status === "closed" && body.status !== "closed") {
    const taken = () => new HttpError("This customer already has an open chat. Open that one instead.", 409);
    // D2b: one open chat per customer AND number. A null number means the default number.
    const others = await query(
      env,
      "select id, number_id from conversations where business_id = $1 and customer_id = $2 and status <> 'closed' and id <> $3",
      [businessId, existing.customer_id, existing.id]
    );
    if (others.length) {
      const mine = existing.number_id || null;
      let defId = null;
      if (mine === null || others.some((o) => !o.number_id)) {
        const def = await defaultNumberForBusiness(env, businessId).catch(() => null);
        defId = def && def.id ? def.id : null;
      }
      if (others.some((o) => (o.number_id || defId) === (mine || defId))) throw taken();
    }
    try {
      current = await updateOne(env, "conversations", { id: params.id, business_id: businessId }, { status: "assistant", awaiting_route: false });
      await noteEvent(env, businessId, params.id, "reopened", { actor: a.uid });
    } catch (err) {
      if (/conversations_one_open_per_customer/.test(err instanceof Error ? err.message : String(err))) throw taken();
      throw err;
    }
  }

  // An agent who takes over a chat nobody has picked up becomes its owner.
  // Claimed first, so two agents tapping Take over at once have one winner.
  if (body.status === "human" && !(await claimIfUnassigned(env, a, current))) {
    throw new HttpError("Someone else got this chat first. Reload to see who has it.", 409);
  }

  const updated = await updateOne(env, "conversations", { id: params.id, business_id: businessId }, { status: body.status, awaiting_route: false });
  const eventType = body.status === "human" ? "handoff" : body.status === "closed" ? "closed" : "returned";
  await noteEvent(env, businessId, params.id, eventType, { reason: body.status === "closed" ? null : "staff", actor: a.uid });
  return json(updated);
}

// PATCH /api/conversations/:id/keep-human   { keep: true | false }
// H4: keep: true stops the assistant stepping in and the chat going back to it by itself. Only for a chat that is with
// a person; it clears when the chat leaves human.
export async function updateKeepHuman(request, env, params) {
  const a = await actorFrom(request, env);
  const existing = await loadVisibleConversation(env, a, params.id);
  const body = await request.json().catch(() => ({}));
  if (typeof body.keep !== "boolean") throw new HttpError("keep must be true or false", 422);
  if (existing.status !== "human") throw new HttpError("Keep with human only applies to a chat that is with a person.", 409);
  const updated = await updateOne(env, "conversations", { id: params.id, business_id: a.businessId }, { keep_human: body.keep });
  return json(updated);
}

// POST /api/conversations/:id/messages   { text }
// The owner replying directly while they've taken a conversation over.
export async function sendOwnerMessage(request, env, params) {
  const a = await actorFrom(request, env);
  const businessId = a.businessId;
  const uid = a.uid;
  const conversation = await loadVisibleConversation(env, a, params.id);

  const body = await request.json().catch(() => ({}));
  if (body.mediaUrl) {
    return sendOwnerImage(env, { businessId, conversation, params, body, actor: a });
  }
  if (typeof body.text !== "string" || !body.text.trim()) throw new HttpError("text is required", 422);

  const text = body.text.trim();
  if (text.length > MAX_OWNER_MESSAGE_CHARS) {
    throw new HttpError(`text is too long (max ${MAX_OWNER_MESSAGE_CHARS} characters)`, 422);
  }
  if (!(await claimIfUnassigned(env, a, conversation))) {
    throw new HttpError("Someone else got this chat first. Reload to see who has it.", 409);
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
    return json(messageForViewer(last, a.role), 200);
  }

  // Deliver over WhatsApp first; only store the reply if Meta accepts it, so
  // the dashboard never shows a message as sent when it wasn't. Skipped when
  // this business has no connected WhatsApp account (nothing to send through).
  const [customer, account] = await Promise.all([
    selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId }),
    sendingNumberFor(env, businessId, conversation), // D1c: the number this chat came in on
  ]);
  let sent = false;
  if (customer && (!needsWhatsAppNumber(channelOf(conversation)) || account?.status === "connected")) {
    try {
      await getChannel(channelOf(conversation)).sendText(env, {
        businessId,
        to: recipientFor(conversation, customer),
        text,
        from: account && account.phone_number_id,
      });
      sent = true;
    } catch (err) {
      console.error("owner message send failed", err);
      throw new HttpError(sendFailMessage(channelOf(conversation)), 502);
    }
  }

  let message;
  try {
    message = await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: params.id,
      sender: "owner",
      sent_by: uid,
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

  return json(messageForViewer(message, a.role), 201);
}

// Owner sends an image from the dashboard. The browser has already uploaded
// it to chats/<businessId>/ in storage; we validate it, send it to the
// customer by link, and store it as an owner message.
async function sendOwnerImage(env, { businessId, conversation, params, body, actor }) {
  if (typeof body.mediaUrl !== "string") throw new HttpError("Invalid file", 422);
  const url = body.mediaUrl;
  if (!isOwnedFileUrl(env, url, "chats", businessId)) throw new HttpError("Invalid file", 422);
  const caption = typeof body.text === "string" ? body.text.trim().slice(0, 1000) : "";

  const head = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!head || !head.ok) throw new HttpError("Uploaded file not found", 422);
  const mime = (head.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const kind = ownerMediaKind(body.mediaKind);
  const rule = ownerMediaRule(kind);
  if (!rule.types.includes(mime)) throw new HttpError(rule.bad, 422);
  const len = Number(head.headers.get("content-length"));
  if (!Number.isFinite(len) || len <= 0) throw new HttpError("Could not verify file size", 422);
  if (len > rule.max) throw new HttpError(rule.big, 422);
  const fileName = kind === "document" ? cleanFileName(body.fileName) : null;
  if (!(await claimIfUnassigned(env, actor, conversation))) {
    throw new HttpError("Someone else got this chat first. Reload to see who has it.", 409);
  }

  const [customer, account] = await Promise.all([
    selectOne(env, "customers", { id: conversation.customer_id, business_id: businessId }),
    sendingNumberFor(env, businessId, conversation), // D1c: the number this chat came in on
  ]);
  let sent = false;
  if (customer && (!needsWhatsAppNumber(channelOf(conversation)) || account?.status === "connected")) {
    try {
      await getChannel(channelOf(conversation)).sendMedia(env, {
        businessId,
        to: recipientFor(conversation, customer),
        kind,
        url,
        caption: kind === "audio" ? "" : caption,
        filename: fileName,
        from: account && account.phone_number_id,
      });
      sent = true;
    } catch (err) {
      console.error("owner image send failed", err);
      throw new HttpError(sendFailMessage(channelOf(conversation)), 502);
    }
  }

  const text = kind === "audio" ? rule.placeholder : caption || rule.placeholder;
  let message;
  try {
    message = await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: params.id,
      sender: "owner",
      sent_by: actor.uid,
      text,
      media_type: kind,
      media_url: url,
      media_mime: mime,
      media_filename: fileName,
    });
  } catch (err) {
    if (sent) {
      console.error("owner image sent but not saved", err);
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
    console.error("conversation preview update failed", err);
  }
  return json(messageForViewer(message, a.role), 201);
}

// PATCH /api/conversations/:id/consent   { opt_in_status: "unknown" | "opted_in" | "opted_out" }
// The owner sets the marketing consent of the customer in this conversation.
export async function updateCustomerConsent(request, env, params) {
  const a = await actorFrom(request, env);
  const businessId = a.businessId;
  const conversation = await loadVisibleConversation(env, a, params.id);

  const body = await request.json().catch(() => ({}));
  const status = body.opt_in_status;
  if (!["unknown", "opted_in", "opted_out"].includes(status)) {
    throw new HttpError("opt_in_status must be 'unknown', 'opted_in', or 'opted_out'", 422);
  }

  const now = new Date().toISOString();
  const patch = { opt_in_status: status };
  if (status === "opted_in") {
    patch.opt_in_at = now;
    patch.opt_in_source = "owner_manual";
  }
  if (status === "opted_out") {
    patch.opted_out_at = now;
  }

  const updated = await updateOne(env, "customers", { id: conversation.customer_id, business_id: businessId }, patch);
  return json(customerForViewer(updated, a.role));
}
