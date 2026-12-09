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
