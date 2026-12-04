// Verifies a Firebase Auth ID token using Google's public JWKs.
// This is what stands between "anyone can claim to be any user" and real
// authentication — every protected route must call this before trusting
// a uid.
import { jwtVerify, createRemoteJWKSet } from "jose";

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let jwks = null;

export async function verifyIdToken(env, idToken) {
  if (!idToken) throw new AuthError("Missing token");

  // jose caches the keys and rate-limits refetches (cooldown), so a flood of
  // bogus tokens can't cause a flood of requests to Google.
  if (!jwks) jwks = createRemoteJWKSet(new URL(JWKS_URL));

  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, jwks, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
      algorithms: ["RS256"], // Firebase ID tokens are RS256 only
    }));
  } catch (err) {
    // Detail stays in server logs; the client only gets a generic message.
    console.error("ID token rejected:", err.code || err.message);
    throw new AuthError("Invalid or expired token");
  }

  if (!payload.sub) throw new AuthError("Token missing subject");
  return { uid: payload.sub, email: payload.email, emailVerified: payload.email_verified === true };
}

export class AuthError extends Error {}
