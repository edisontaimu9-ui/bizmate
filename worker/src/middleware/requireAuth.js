import { verifyIdToken, AuthError } from "../lib/verifyIdToken.js";
import { HttpError } from "../lib/http.js";
import { enforceRateLimit } from "../lib/rateLimit.js";

// Returns { uid, email } or throws HttpError(401). Call at the top of every
// protected route handler:
//   const { uid } = await requireAuth(request, env);
// Also applies the per-user API rate limit (RL_API binding), so every
// protected route is covered in one place.
export async function requireAuth(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer (.+)$/);
  if (!match) throw new HttpError("Missing or malformed Authorization header", 401);

  let identity;
  try {
    identity = await verifyIdToken(env, match[1]);
  } catch (err) {
    if (err instanceof AuthError) throw new HttpError(err.message, 401);
    throw err;
  }

  await enforceRateLimit(env, "RL_API", identity.uid);
  return identity;
}
