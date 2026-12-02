import { selectMany, deleteOne, updateOne } from "./db.js";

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

// Returns the HTTP status of the push service. 201 means accepted,
// 404 or 410 means the subscription is gone.
async function sendOne(env, endpoint) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(env, endpoint),
      TTL: "3600",
      Urgency: "high",
      Topic: "waiting",
    },
  });
  return res.status;
}

// Push to every device of one business. Never throws.
export async function pushToBusiness(env, businessId) {
  const out = { configured: pushConfigured(env), sent: 0, removed: 0, failed: 0 };
  if (!out.configured) return out;
  let subs = [];
  try {
    subs = await selectMany(env, "push_subscriptions", { business_id: businessId }, { limit: 20 });
  } catch (err) {
    console.error("push: could not load subscriptions", err instanceof Error ? err.message : String(err));
    return out;
  }
  await Promise.all(
    subs.map(async (s) => {
      try {
        const status = await sendOne(env, s.endpoint);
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
