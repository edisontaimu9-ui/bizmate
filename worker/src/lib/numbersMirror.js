import { query } from "./db.js";

// D1a: keeps whatsapp_numbers in step with whatsapp_accounts (one default row per
// business). A failure here must never break connecting or disconnecting: errors are
// logged and swallowed. If the table does not exist yet (SQL not run), this does nothing
// visible. D1b: whatsapp_numbers is now READ for the webhook, tokens and health, so a
// stale row after a failed disconnect or number change would keep an old number alive.
// That is why a failed mirror is tried once more, and the result is returned (true = in step).

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

// Call after whatsapp_accounts was saved. account = the saved row. Never throws.
// opts.previous = the phone number id the account had BEFORE this save. When the owner
// changed number, only that old number's row is deleted. Any other default flag is demoted,
// never deleted, so an extra number is never lost (D1c-2).
export async function mirrorAccount(env, account, opts = {}) {
  if (await mirrorOnce(env, account, opts)) return true;
  return mirrorOnce(env, account, opts);
}

async function mirrorOnce(env, account, opts) {
  try {
    if (!account || !account.phone_number_id || account.status !== "connected") {
      await dropDefault(env, account && account.business_id);
      return true;
    }
    const previous = opts && opts.previous;
    if (previous && previous !== account.phone_number_id) {
      // The owner changed number on the main card: the old number is dropped.
      await query(
        env,
        "DELETE FROM whatsapp_numbers WHERE business_id = $1 AND phone_number_id = $2",
        [account.business_id, previous]
      );
    }
    // The account's number is the default; any other default flag is just cleared.
    await query(
      env,
      "UPDATE whatsapp_numbers SET is_default = false WHERE business_id = $1 AND is_default AND phone_number_id <> $2",
      [account.business_id, account.phone_number_id]
    );
    await query(
      env,
      "INSERT INTO whatsapp_numbers (business_id, phone_number_id, waba_id, status, is_default, access_token_enc, app_secret_enc, verify_token, webhook_key, connected_at) " +
        "VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9) " +
        "ON CONFLICT (phone_number_id) DO UPDATE SET waba_id = excluded.waba_id, status = excluded.status, " +
        "is_default = true, access_token_enc = excluded.access_token_enc, app_secret_enc = excluded.app_secret_enc, " +
        "verify_token = excluded.verify_token, webhook_key = excluded.webhook_key, connected_at = excluded.connected_at " +
        "WHERE whatsapp_numbers.business_id = excluded.business_id",
      [
        account.business_id, account.phone_number_id, account.waba_id, account.status,
        account.access_token_enc, account.app_secret_enc, account.verify_token, account.webhook_key, account.connected_at,
      ]
    );
    return true;
  } catch (err) {
    console.error("numbers mirror failed (is whatsapp_numbers created?)", msg(err));
    return false;
  }
}

async function dropDefault(env, businessId) {
  if (!businessId) return;
  // D1c-2: disconnecting WhatsApp disconnects every number of the business.
  await query(env, "DELETE FROM whatsapp_numbers WHERE business_id = $1", [businessId]);
}
