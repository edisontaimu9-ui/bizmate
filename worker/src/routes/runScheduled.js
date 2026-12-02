import { json, HttpError } from "../lib/http.js";
import { runDueWork } from "../lib/drip.js";

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// POST /api/internal/run-scheduled  (header: Authorization: Bearer <SCHEDULER_TOKEN>)
// Called every minute or two by an external pinger, because the Workers Free plan
// cron limit is used up. Sends due scheduled template messages (up to TICK_BUDGET per call, default 5).
export async function runScheduledHttp(request, env) {
  const expected = String(env.SCHEDULER_TOKEN || "");
  if (expected.length < 20) throw new HttpError("Scheduler is not configured", 503);
  const header = request.headers.get("Authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!safeEqual(given, expected)) throw new HttpError("Unauthorized", 401);
  await runDueWork(env);
  return json({ ok: true });
}
