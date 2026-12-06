import { query } from "./db.js";
import { getChannel, isKnownChannel, DEFAULT_CHANNEL } from "./channels/index.js";

// E1: the channels this business has chats on, for the inbox Channel filter and badge.
// Any role may read it (labels only). A failed read (the E1 SQL not run yet) or a business with
// only WhatsApp gives fewer than two entries, so the inbox simply shows no channel controls.
export async function listInboxChannels(env, businessId) {
  try {
    const rows = await query(env, "select distinct channel from conversations where business_id = $1", [businessId]);
    const names = new Set(rows.map((r) => r.channel).filter(isKnownChannel));
    if (names.size) names.add(DEFAULT_CHANNEL);
    return [...names].sort().map((n) => ({ id: n, label: getChannel(n).label }));
  } catch (err) {
    console.error("inbox channels read failed:", err instanceof Error ? err.message : String(err));
    return [];
  }
}
