// H2: the label for a chat's status. "human" is split in two: waiting for a first reply, or with the team.
// Same rule as worker/src/lib/humanState.js (kept in two places on purpose: no build step).
export function humanPhase(c) {
  if (!c || c.status !== "human") return null;
  const since = c.human_since ? Date.parse(c.human_since) : NaN;
  if (Number.isNaN(since)) return null;
  const staff = c.last_staff_reply_at ? Date.parse(c.last_staff_reply_at) : NaN;
  return !Number.isNaN(staff) && staff >= since ? "with_team" : "waiting";
}

export function statusLabel(c) {
  const p = humanPhase(c);
  if (p === "waiting") return c.bot_assist_at ? "waiting (bot helping)" : "waiting for reply";
  if (p === "with_team") return "with team";
  return c.status;
}
