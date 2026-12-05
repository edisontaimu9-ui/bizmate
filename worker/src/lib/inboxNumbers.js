import { query } from "./db.js";

// D2: the business's connected numbers, for the Number filter and the number tag on the inbox.
// Any role may read it (it holds the business's own numbers, no credentials). A failed read
// gives an empty list, so the inbox simply shows no number controls.
export async function listInboxNumbers(env, businessId) {
  try {
    const rows = await query(
      env,
      "SELECT n.id, n.label, n.phone_number_id, n.is_default, h.display_phone_number " +
        "FROM whatsapp_numbers n LEFT JOIN number_health h ON h.phone_number_id = n.phone_number_id " +
        "WHERE n.business_id = $1 AND n.status = 'connected' ORDER BY n.is_default DESC, n.created_at",
      [businessId]
    );
    return rows.map((r) => ({
      id: r.id,
      label: r.label || r.display_phone_number || r.phone_number_id,
      is_default: Boolean(r.is_default),
    }));
  } catch (err) {
    console.error("inbox numbers read failed:", err instanceof Error ? err.message : String(err));
    return [];
  }
}
