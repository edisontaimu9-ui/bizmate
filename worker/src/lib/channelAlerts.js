import { pushToBusiness } from "./webpush.js";
import { forwardChannelToOwner } from "./ownerRelay.js";
import { customerLabel, handleLabel } from "./phoneMask.js";
import { summarize } from "./flowEngine.js";

// What staff are told after a customer's text message on a channel with no phone number
// (Telegram, web chat). The same moments as on WhatsApp: a booking request, a finished flow,
// a new complaint, a chat waiting for a person. Each one is a push alert to the dashboard and,
// when the business has WhatsApp connected and an owner number set, a forward to the owner's
// WhatsApp that the owner can swipe-reply to. Never throws (both parts are best effort).
//
//   channelLabel: "Telegram" | "Web chat"      handleName: "Telegram contact" | "Web visitor"
export async function alertAfterInbound(env, businessId, { channelLabel, handleName, name, externalId, text, result }) {
  const shown = customerLabel(name, null, handleLabel(handleName, externalId));
  const conv = result.conversation;
  const conversationId = conv && conv.id;
  const forward = (body) =>
    conv ? forwardChannelToOwner(env, businessId, { conversation: conv, channelLabel, name, handle: handleLabel(handleName, externalId), text: body }) : null;

  if (result.bookingRequested) {
    const b = result.bookingRequested;
    await pushToBusiness(env, businessId, { body: `${shown} wants to book ${b.when}.`, conversationId });
    await forward(`Appointment request${b.service ? " for " + b.service : ""}: ${b.when}. Confirm or decline on the Appointments page.`);
  }
  if (result.flowCompleted) {
    const f = result.flowCompleted;
    const hot = f.lead && f.lead.status === "hot";
    await pushToBusiness(env, businessId, { body: `${hot ? "HOT LEAD: " : ""}${shown} completed "${f.flowName}".`, conversationId });
    await forward(summarize(f.flowName, f.answers, f.lead));
  }
  if (result.complaintNew && !result.duplicate) {
    await pushToBusiness(env, businessId, { body: `Complaint from ${shown}.`, conversationId });
    // A chat that is also handed to a person is forwarded by the handoff below.
    if (!conv || conv.status !== "human") await forward(`COMPLAINT: ${text}`);
  }
  if (conv && conv.status === "human" && !result.duplicate) {
    await pushToBusiness(env, businessId, { body: `${shown} is waiting for you.`, conversationId });
    await forward(text);
  }
}
