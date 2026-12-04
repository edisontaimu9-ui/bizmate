import { isAllowedPhoneNumberId } from "./credentials.js";

// The Sync button sends with the connected number's token. For a shared number
// that is the operator's Worker-wide token, and the catalogue ID is typed by the
// tenant, so Sync is refused there. Returns the message to show, or null if allowed.
export async function syncBlock(env, account) {
  const id = account && account.phone_number_id;
  if (!id) return null; // not connected: the caller reports that on its own
  if (!(await isAllowedPhoneNumberId(env, id))) return null; // own Meta app and own token
  return "Sync is not available on a shared WhatsApp number. Use \"Download catalogue file (CSV)\" and upload it in Commerce Manager under Data sources.";
}
