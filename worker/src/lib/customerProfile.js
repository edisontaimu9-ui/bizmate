import { query } from "./db.js";
import { HttpError } from "./http.js";
import { normalizePhone } from "./phone.js";
import { getChannel, isKnownChannel } from "./channels/index.js";

// E5: what the profile panel shows for a customer: their channels, their chats, merge history,
// people who may be the same person, and a search to merge by hand. Owner and manager only.

const chanLabel = (c) => (isKnownChannel(c) ? getChannel(c).label : c);

// How a profile is named in lists: the name, else the number, else its first channel.
export function profileLabel(c) {
  if (c.name) return c.name;
  if (c.whatsapp_number) return `+${c.whatsapp_number}`;
  return `${chanLabel(c.first_channel || "web")} contact`;
}

async function loadCustomer(env, businessId, id) {
  const rows = await query(env, "select * from customers where id = $1 and business_id = $2", [id, businessId]);
  if (!rows[0]) throw new HttpError("Profile not found", 404);
  return rows[0];
}

// SQL: the digits of a typed number the way normalizePhone writes them (a 10 digit 0xxxxxxxxx gets 265).
const CF_PHONE =
  "(case when length(regexp_replace(coalesce(o.custom_fields->>'phone', ''), '[^0-9]', '', 'g')) = 10 and regexp_replace(o.custom_fields->>'phone', '[^0-9]', '', 'g') like '0%' " +
  "then '265' || substr(regexp_replace(o.custom_fields->>'phone', '[^0-9]', '', 'g'), 2) else regexp_replace(coalesce(o.custom_fields->>'phone', ''), '[^0-9]', '', 'g') end)";

// Other profiles that may be the same person: they typed (or share) the same phone number or
// email. These are SUGGESTIONS only. A typed number is not proof of who someone is.
export async function suggestionsFor(env, businessId, customer) {
  const phones = new Set();
  if (customer.whatsapp_number) phones.add(customer.whatsapp_number);
  const typed = customer.custom_fields && customer.custom_fields.phone;
  if (typed) phones.add(normalizePhone(typed));
  const email = customer.custom_fields && customer.custom_fields.email ? String(customer.custom_fields.email).toLowerCase() : "";
  const list = [...phones].filter((p) => p.length >= 7);
  if (!list.length && !email) return [];
  const rows = await query(
    env,
    "select o.id, o.name, o.whatsapp_number, o.first_channel, o.last_message_at from customers o " +
      "where o.business_id = $1 and o.id <> $2 and o.merged_into is null and (" +
      "o.whatsapp_number = any($3::text[]) or " + CF_PHONE + " = any($3::text[]) or " +
      "($4 <> '' and lower(o.custom_fields->>'email') = $4)) " +
      // never suggest two profiles that both have a WhatsApp number
      (customer.whatsapp_number ? "and o.whatsapp_number is null " : "") +
      "order by o.last_message_at desc nulls last limit 5",
    [businessId, customer.id, `{${list.join(",")}}`, email]
  );
  return rows.map((r) => ({ id: r.id, label: profileLabel(r), channel: r.first_channel || null, last_message_at: r.last_message_at }));
}

// Search by hand: name, number, typed phone or email.
export async function searchProfiles(env, businessId, excludeId, q) {
  const term = String(q || "").trim().slice(0, 60);
  if (term.length < 2) return [];
  const digits = term.replace(/\D/g, "");
  const rows = await query(
    env,
    "select id, name, whatsapp_number, first_channel, last_message_at from customers o " +
      "where business_id = $1 and id <> $2 and merged_into is null and (" +
      "name ilike $3 or lower(custom_fields->>'email') like $4 or ($5 <> '' and (whatsapp_number like $6 or regexp_replace(coalesce(custom_fields->>'phone',''), '[^0-9]', '', 'g') like $6))) " +
      "order by last_message_at desc nulls last limit 15",
    [businessId, excludeId, `%${term.replace(/[%_\\]/g, "")}%`, `%${term.toLowerCase().replace(/[%_\\]/g, "")}%`, digits.length >= 4 ? digits : "", `%${digits.replace(/^0/, "")}%`]
  );
  return rows.map((r) => ({ id: r.id, label: profileLabel(r), channel: r.first_channel || null, has_number: Boolean(r.whatsapp_number), last_message_at: r.last_message_at }));
}

export async function profileOf(env, businessId, id) {
  const c = await loadCustomer(env, businessId, id);
  if (c.merged_into) return { merged_into: c.merged_into };
  const [identities, chats, merges, suggestions, events] = await Promise.all([
    query(env, "select id, channel, external_id, display_name from customer_identities where customer_id = $1 and business_id = $2 order by created_at", [id, businessId]),
    query(
      env,
      "select id, channel, status, last_message_at, last_message_preview from conversations where customer_id = $1 and business_id = $2 order by last_message_at desc nulls last limit 30",
      [id, businessId]
    ),
    query(
      env,
      "select m.id, m.created_at, m.method, m.undone_at, m.merged_id, m.kept_id, m.snapshot->'merged_before'->>'name' as merged_name, m.snapshot->'merged_before'->>'first_channel' as merged_channel " +
        "from customer_merges m where m.business_id = $1 and (m.kept_id = $2 or m.merged_id = $2) order by m.created_at desc limit 10",
      [businessId, id]
    ).catch(() => []),
    suggestionsFor(env, businessId, c).catch((err) => {
      console.error("suggestions failed:", err instanceof Error ? err.message : String(err));
      return [];
    }),
    // I4c: what outside systems recorded, for this profile and any profile merged into it.
    query(
      env,
      "select id, kind, reference, amount, currency, status, note, created_at from external_events where business_id = $2 and customer_id in " +
        "(select id from customers where business_id = $2 and (id = $1 or merged_into = $1)) order by created_at desc limit 20",
      [id, businessId]
    ).catch(() => []), // before db/i4c.sql
  ]);
  const hasWa = identities.some((i) => i.channel === "whatsapp");
  return {
    id: c.id,
    label: profileLabel(c),
    whatsapp_number: c.whatsapp_number || null,
    // WhatsApp first, then the others in the order they were added.
    channels: [
      ...(c.whatsapp_number && !hasWa ? [{ channel: "whatsapp", label: "WhatsApp", detail: `+${c.whatsapp_number}` }] : []),
      ...identities.map((i) => ({
        channel: i.channel,
        label: chanLabel(i.channel),
        detail: i.channel === "whatsapp" ? `+${i.external_id}` : i.display_name || `…${String(i.external_id).slice(-4)}`,
      })),
    ].sort((a, b) => (b.channel === "whatsapp") - (a.channel === "whatsapp")),
    chats: chats.map((x) => ({ id: x.id, channel: x.channel || "whatsapp", channel_label: chanLabel(x.channel || "whatsapp"), status: x.status, last_message_at: x.last_message_at, preview: x.last_message_preview })),
    merges: merges.map((m) => ({
      id: m.id,
      created_at: m.created_at,
      method: m.method,
      undone: Boolean(m.undone_at),
      role: m.kept_id === id ? "kept" : "merged",
      other_label: m.merged_name || `${chanLabel(m.merged_channel || "web")} contact`,
    })),
    suggestions,
    events,
  };
}

// One timeline of every channel: the latest messages across all of the customer's chats.
export async function timelineOf(env, businessId, id, limit = 60) {
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 60));
  await loadCustomer(env, businessId, id);
  const rows = await query(
    env,
    "select m.id, m.sender, m.text, m.media_type, m.created_at, c.id as conversation_id, c.channel " +
      "from messages m join conversations c on c.id = m.conversation_id " +
      `where c.customer_id = $1 and c.business_id = $2 order by m.created_at desc limit ${n}`,
    [id, businessId]
  );
  return rows.reverse().map((m) => ({ ...m, channel: m.channel || "whatsapp", channel_label: chanLabel(m.channel || "whatsapp") }));
}
