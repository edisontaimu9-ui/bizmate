// H2: the two human states. A chat in status "human" is either
//   waiting: nobody on the team has replied since it went to a person, or
//   with team: someone has replied since (the bot stays quiet).
// The status column itself is unchanged; human_since and last_staff_reply_at (kept by two
// database triggers, see db/h2.sql) tell the two apart.

export const TEAM_ALERT = "I've alerted the team. They'll reply here soon.";

// The handoff reply with the one-time team line added.
export function withTeamAlert(reply) {
  return `${String(reply ?? "").trim()}\n\n${TEAM_ALERT}`;
}

// "waiting", "with_team", or null when the chat is not with a person (or the columns are not there yet).
export function humanPhase(c) {
  if (!c || c.status !== "human") return null;
  const since = c.human_since ? Date.parse(c.human_since) : NaN;
  if (Number.isNaN(since)) return null;
  const staff = c.last_staff_reply_at ? Date.parse(c.last_staff_reply_at) : NaN;
  return !Number.isNaN(staff) && staff >= since ? "with_team" : "waiting";
}

// ---- H3: the assistant steps in when the team is slow ----
export const STEP_IN_LEAD = "The team is busy at the moment, sorry for the wait. I can help meanwhile.";
export const STEP_IN_NUDGE = STEP_IN_LEAD + " Ask me about our products, prices or opening hours. Your earlier question is with the team and they'll reply here.";
const DEFAULT_STEP_IN_MINUTES = 5;
const HANDOFF_SLACK_MS = 2 * 60 * 1000; // the customer message that caused a handoff is stored a moment before human_since
const WINDOW_MS = 12 * 60 * 60 * 1000; // no step-in for a customer who last wrote more than 12 hours ago
export { HANDOFF_SLACK_MS };

// Minutes without a staff reply before the assistant steps in. env.HUMAN_STEP_IN_MINUTES, 1 to 120, default 5.
export function stepInMinutes(env) {
  const n = Math.floor(Number(env && env.HUMAN_STEP_IN_MINUTES));
  return Number.isFinite(n) && n >= 1 && n <= 120 ? n : DEFAULT_STEP_IN_MINUTES;
}

// True while the assistant answers a chat that is with a person but still waiting: it stepped in and nobody
// on the team has replied since the handoff. A staff reply ends it at once (the chat is then with team).
export function botAssisting(c) {
  return humanPhase(c) === "waiting" && Boolean(c && c.bot_assist_at);
}

// Words that mean a person should handle it: payments, orders, refunds, cancellations, complaints.
const SENSITIVE = /\b(pay|paid|payment|payments|refund|refunded|deposit|receipt|invoice|order|orders|ordered|cancel|cancelled|complain|complaint|scam|fraud|stolen|damaged|broken|wrong)\b/i;

// What the sweep does with a chat that has waited long enough.
//   skip     nobody is really waiting (a person took the chat over by hand, or the customer wrote long ago)
//   notify   a person must handle it (complaint, payment or order words, assistant switched off): only remind the team
//   step_in  the assistant steps in
// texts: the customer messages of this handoff. lastCustomerAt: when the customer last wrote.
export function stepInDecision({ intent, texts, lastCustomerAt, humanSince, now = Date.now() }) {
  const last = lastCustomerAt ? Date.parse(lastCustomerAt) : NaN;
  const since = humanSince ? Date.parse(humanSince) : NaN;
  if (Number.isNaN(last) || Number.isNaN(since)) return { action: "skip", reason: "no customer message" };
  if (last < since - HANDOFF_SLACK_MS) return { action: "skip", reason: "nobody is waiting" };
  if (now - last > WINDOW_MS) return { action: "skip", reason: "customer wrote long ago" };
  if (intent === "complaint" || (texts || []).some((t) => SENSITIVE.test(String(t || "")))) return { action: "notify", reason: "needs a person" };
  return { action: "step_in", reason: "ok" };
}
