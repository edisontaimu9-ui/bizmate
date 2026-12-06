// C8: customer phone numbers are for owner and manager only.
// Agents reply through BizMate, so they never need the number. Every place that
// sends a customer to an agent goes through this file.
//
// Masked form: ***567 (the last 3 digits). A customer name that is really a number
// (some people save their number as their name) is masked the same way.
// Not covered on purpose: a number the customer types inside a message.

export function digitsOf(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function maskNumber(number) {
  const d = digitsOf(number);
  return d.length >= 3 ? "***" + d.slice(-3) : "***";
}

// 7 digits or more in a name means it is a phone number, not a name.
export function looksLikeNumber(text) {
  return digitsOf(text).length >= 7;
}

// A name that is safe to show an agent: a real name stays, a number-like one is masked.
export function safeName(name) {
  if (name === null || name === undefined) return null;
  return looksLikeNumber(name) ? maskNumber(name) : name;
}

// One short label for a notification: the name, else "Customer ***567".
// fallback replaces the label when there is neither a name nor a number to show.
export function customerLabel(name, number, fallback = "A customer") {
  const n = String(name ?? "").trim();
  if (n && !looksLikeNumber(n)) return n;
  if (n) return "Customer " + maskNumber(n);
  if (digitsOf(number).length >= 3) return "Customer " + maskNumber(number);
  return fallback;
}

// E1: a customer on a channel with no phone number (web chat, Telegram, ...) is shown by a
// handle: the channel label and the last 4 characters of their id, e.g. "Web visitor 4f2a".
// The id is not a phone number, so it is safe for every role.
export function handleLabel(channelLabel, externalId) {
  const id = String(externalId ?? "").replace(/[^a-z0-9]/gi, "");
  return id.length >= 4 ? `${channelLabel} ${id.slice(-4)}` : channelLabel;
}

// The customer as this viewer may see it. Owner and manager get it unchanged.
export function customerForViewer(customer, role) {
  if (!customer || role !== "agent") return customer;
  // Details collected by a flow (custom_fields) can hold a number the customer typed: mask those values.
  let fields = customer.custom_fields;
  if (fields && typeof fields === "object" && !Array.isArray(fields)) {
    fields = Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [k, typeof v === "string" && looksLikeNumber(v) ? maskNumber(v) : v])
    );
  }
  return {
    ...customer,
    ...(fields === undefined ? {} : { custom_fields: fields }),
    // No number (a customer who only has a non-phone channel) stays empty instead of "***".
    whatsapp_number: customer.whatsapp_number ? maskNumber(customer.whatsapp_number) : customer.whatsapp_number,
    name: safeName(customer.name),
    number_masked: true,
  };
}

// WhatsApp message ids (wamid...) carry the sender's number in base64, so an agent
// never gets them.
export function messageForViewer(message, role) {
  if (!message || role !== "agent") return message;
  const { whatsapp_message_id, ...rest } = message;
  return rest;
}
