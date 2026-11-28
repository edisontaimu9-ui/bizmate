import { HttpError } from "./http.js";

// Thin wrapper over Cloudflare's rate-limit bindings (declared in
// wrangler.toml). It's an abuse guard, not exact accounting: counters are
// per Cloudflare location. FAILS OPEN if a binding is missing or errors, so
// a config mistake can't take the whole API down.
export async function withinLimit(env, binding, key) {
  const rl = env[binding];
  if (!rl || !key) return true;
  try {
    const { success } = await rl.limit({ key: String(key) });
    return success;
  } catch (err) {
    console.error(`rate limit check failed (${binding})`, err);
    return true;
  }
}

// For HTTP routes: throws 429 when over the limit.
export async function enforceRateLimit(env, binding, key) {
  if (!(await withinLimit(env, binding, key))) {
    throw new HttpError("Too many requests — please slow down and try again shortly.", 429);
  }
}
