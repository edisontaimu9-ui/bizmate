import { selectMany, deleteOne, updateOne, query } from "./db.js";

// Web Push without a payload (no message encryption needed): the Worker sends
// an empty push signed with the VAPID keys, and the service worker shows a
// fixed "A customer is waiting" notification. Secrets: VAPID_PUBLIC_KEY (base64url,
// 65 byte uncompressed P-256 point), VAPID_PRIVATE_KEY (base64url, 32 byte d),
// VAPID_SUBJECT (mailto: address).

const enc = new TextEncoder();

function b64uToBytes(s) {
  const b = String(s).trim().replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64u(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pushConfigured(env) {
  return !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
}

// Only real browser push services are accepted as endpoints, so a signed in
// user cannot make the Worker call an arbitrary URL.
export function isAllowedPushEndpoint(endpoint) {
  let u;
  try {
    u = new URL(String(endpoint));
  } catch (e) {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  return (
    h === "fcm.googleapis.com" ||
    h.endsWith(".push.services.mozilla.com") ||
    h.endsWith(".push.apple.com") ||
    h.endsWith(".notify.windows.com")
  );
}

export async function vapidHeader(env, endpoint) {
  const pub = b64uToBytes(env.VAPID_PUBLIC_KEY);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY is not a valid P-256 key");
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: bytesToB64u(pub.slice(1, 33)),
    y: bytesToB64u(pub.slice(33, 65)),
    d: String(env.VAPID_PRIVATE_KEY).trim(),
    ext: true,
  };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const header = bytesToB64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = bytesToB64u(
    enc.encode(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: String(env.VAPID_SUBJECT || "mailto:admin@trybizmate.online").trim(),
      })
    )
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${payload}`))
  );
  return `vapid t=${header}.${payload}.${bytesToB64u(sig)}, k=${String(env.VAPID_PUBLIC_KEY).trim()}`;
}

function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

async function hkdf(salt, ikm, info, bytes) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}

// RFC 8291 message encryption (aes128gcm, one record, no padding).
// p256dh and authSecret are the base64url values from the browser subscription.
// opts.asKeyPair and opts.salt exist only so tests can use the RFC vector.
export async function encryptPayload(plain, p256dh, authSecret, opts = {}) {
  const uaPublic = b64uToBytes(p256dh);
  const auth = b64uToBytes(authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("bad p256dh");
  if (auth.length !== 16) throw new Error("bad auth secret");
  const asPair =
    opts.asKeyPair || (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asPair.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asPair.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const data = concat(typeof plain === "string" ? enc.encode(plain) : plain, new Uint8Array([2]));
  if (data.length > 3000) throw new Error("payload too large");
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, data));
  // header: salt (16), record size 4096 (4 bytes), key id length (1), key id = sender public key (65)
  return concat(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([65]), asPublic, cipher);
}

function clip(s, n) {
  return String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
}

// opts: { body, conversationId, tag, url, mention }. Returns null for a plain empty push.
// tag and url are for pushes that are not about one chat (problems).
export function buildMessage(opts) {
  if (!opts) return null;
  const id = String(opts.conversationId || "").replace(/[^A-Za-z0-9-]/g, "");
  const tag = String(opts.tag || "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 32);
  const page = /^\/pages\/[a-z-]+\.html$/.test(String(opts.url || "")) ? String(opts.url) : "";
  // E12: a mention is its own notification (own tag and topic), so it does not replace or get
  // replaced by the "customer is waiting" push of the same chat.
  const mention = !!opts.mention && !!id;
  return {
    topic: mention ? `m${id.replace(/-/g, "")}`.slice(0, 32) : id.replace(/-/g, "").slice(0, 32) || tag.replace(/-/g, "") || "waiting",
    data: {
      title: "BizMate",
      body: clip(opts.body, 140) || (mention ? "You were mentioned in a note." : "A customer is waiting for you."),
      url: id ? `/pages/conversation.html?id=${id}` : page || "/pages/conversations.html",
      tag: mention ? `mention-${id}` : id ? `chat-${id}` : tag || "waiting",
    },
  };
}

// Returns the HTTP status of the push service. 201 means accepted,
// 404 or 410 means the subscription is gone. If encryption fails the device
// still gets an empty push (the service worker then shows the fixed text).
async function sendOne(env, sub, message) {
  const headers = {
    Authorization: await vapidHeader(env, sub.endpoint),
    TTL: "3600",
    Urgency: "high",
    Topic: message ? message.topic : "waiting",
  };
  let body;
  if (message) {
    try {
      body = await encryptPayload(JSON.stringify(message.data), sub.p256dh, sub.auth);
      headers["Content-Encoding"] = "aes128gcm";
      headers["Content-Type"] = "application/octet-stream";
    } catch (err) {
      console.error("push: encryption failed, sending empty push", err instanceof Error ? err.message : String(err));
      body = undefined;
    }
  }
  const res = await fetch(sub.endpoint, { method: "POST", headers, body });
  return res.status;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The audience query for one chat. level 0 = the C7 rule, 1 adds the D3 number coverage for free chats
// (WhatsApp chats only), 2 adds the E10 channel coverage.
function chatTargetsSql(level) {
  const numbers = `(not m.numbers_limited or (select coalesce(channel, 'whatsapp') from ch) <> 'whatsapp' or exists (select 1 from number_members nm
          where nm.business_id = $1 and nm.uid = m.uid
            and nm.number_id = coalesce((select number_id from ch), (select d.id from whatsapp_numbers d where d.business_id = $1 and d.is_default limit 1))))`;
  const channels = `(not m.channels_limited or exists (select 1 from channel_members cm
          where cm.business_id = $1 and cm.uid = m.uid
            and cm.channel = (select coalesce(channel, 'whatsapp') from ch)))`;
  const free = level === 0 ? "m.available" : level === 1 ? `(m.available and ${numbers})` : `(m.available and ${numbers} and ${channels})`;
  return `with ch as (select assigned_to, number_id, channel from conversations where id = $2 and business_id = $1)
       select s.* from push_subscriptions s
         join business_members m on m.uid = s.user_uid and m.business_id = s.business_id
        where s.business_id = $1
          and (m.role in ('owner', 'manager')
               or (m.role = 'agent' and exists (select 1 from ch)
                   and case when (select assigned_to from ch) is not null
                            then m.uid = (select assigned_to from ch)
                            else ${free} end))
        order by s.created_at limit 20`;
}

// Which devices get a push (C7). Owner and manager devices always get it.
//  - about one chat (opts.conversationId): the person holding it; if nobody holds
//    it, every agent who is available. Agents never get a push (customer name,
//    message) for a chat that someone else holds.
//  - opts.toUid: only that person's devices (the test push).
//  - opts.everyone: every device of the business (a count only, no customer data).
//  - anything else (problems with sends): owner and manager only.
export async function selectPushTargets(env, businessId, opts) {
  const o = opts || {};
  if (o.everyone) return selectMany(env, "push_subscriptions", { business_id: businessId }, { limit: 20 });
  if (o.toUid) {
    return selectMany(env, "push_subscriptions", { business_id: businessId, user_uid: String(o.toUid) }, { limit: 20 });
  }
  const chatId = String(o.conversationId || "");
  if (UUID_RE.test(chatId)) {
    // D3 and E10: for a chat nobody holds, an agent limited to some WhatsApp numbers or channels only hears about the ones they cover.
    // Without the E10 columns the first query fails and the D3 one runs, without the D3 columns the C7 rule runs, so nothing breaks before the SQL.
    try {
      return await query(env, chatTargetsSql(2), [businessId, chatId]);
    } catch (err) {
      console.error("push: channel coverage audience failed, using the number one", err instanceof Error ? err.message : String(err));
      try {
        return await query(env, chatTargetsSql(1), [businessId, chatId]);
      } catch (err2) {
        console.error("push: number coverage audience failed, using the plain one", err2 instanceof Error ? err2.message : String(err2));
        return query(env, chatTargetsSql(0), [businessId, chatId]);
      }
    }
  }
  return query(
    env,
    `select s.* from push_subscriptions s
       join business_members m on m.uid = s.user_uid and m.business_id = s.business_id
      where s.business_id = $1 and m.role in ('owner', 'manager')
      order by s.created_at limit 20`,
    [businessId]
  );
}

// Push to the devices that should hear about this (see selectPushTargets). Never throws.
// opts (optional): { body, conversationId, tag, url, toUid, everyone }.
export async function pushToBusiness(env, businessId, opts) {
  const out = { configured: pushConfigured(env), sent: 0, removed: 0, failed: 0 };
  if (!out.configured) return out;
  const message = buildMessage(opts);
  let subs = [];
  try {
    subs = await selectPushTargets(env, businessId, opts);
  } catch (err) {
    // The audience query needs the C7 columns. If it fails, notify everyone as before
    // rather than going silent.
    console.error("push: audience query failed, using every device", err instanceof Error ? err.message : String(err));
    try {
      subs = await selectMany(env, "push_subscriptions", { business_id: businessId }, { limit: 20 });
    } catch (err2) {
      console.error("push: could not load subscriptions", err2 instanceof Error ? err2.message : String(err2));
      return out;
    }
  }
  await Promise.all(
    subs.map(async (s) => {
      try {
        const status = await sendOne(env, s, message);
        if (status === 404 || status === 410) {
          await deleteOne(env, "push_subscriptions", { id: s.id });
          out.removed++;
        } else if (status >= 200 && status < 300) {
          await updateOne(env, "push_subscriptions", { id: s.id }, { last_ok_at: new Date().toISOString(), last_error: null });
          out.sent++;
        } else {
          await updateOne(env, "push_subscriptions", { id: s.id }, { last_error: `HTTP ${status}` });
          out.failed++;
        }
      } catch (err) {
        out.failed++;
        console.error("push: send failed", err instanceof Error ? err.message : String(err));
        try {
          await updateOne(env, "push_subscriptions", { id: s.id }, { last_error: String(err instanceof Error ? err.message : err).slice(0, 200) });
        } catch (e) {}
      }
    })
  );
  return out;
}

// Push about a failed automated send. kind: "send", "sched" or "seq" (one
// notification tag per kind, a newer one replaces the older on the device).
// page: "/pages/templates.html" or "/pages/sequences.html". Never throws.
export async function pushProblem(env, businessId, kind, body, page) {
  return pushToBusiness(env, businessId, { body, tag: `problem-${kind}`, url: page });
}

// Collect failures during one scheduler run, then send ONE push per business.
export function noteFailure(map, businessId, name) {
  const e = map.get(businessId) || { n: 0, names: new Set() };
  e.n++;
  if (name) e.names.add(String(name));
  map.set(businessId, e);
}

export async function pushFailures(env, map, kind, label, page) {
  for (const [businessId, e] of map) {
    const one = e.names.size === 1 ? ` "${[...e.names][0]}"` : "";
    await pushProblem(env, businessId, kind, `${label}${one} failed for ${e.n} contact(s). See Problems in the bell.`, page);
  }
}
