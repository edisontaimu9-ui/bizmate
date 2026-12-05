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
export async function mirrorAccount(env, account) {
  if (await mirrorOnce(env, account)) return true;
  return mirrorOnce(env, account);
}

async function mirrorOnce(env, account) {
  try {
    if (!account || !account.phone_number_id || account.status !== "connected") {
      await dropDefault(env, account && account.business_id);
      return true;
    }
    // A default row that points at another number is replaced (the owner changed number).
    await query(
      env,
      "DELETE FROM whatsapp_numbers WHERE business_id = $1 AND is_default AND phone_number_id <> $2",
      [account.business_id, account.phone_number_id]
    );
    await query(
      env,
      "INSERT INTO whatsapp_numbers (business_id, phone_number_id, waba_id, status, is_default, access_token_enc, app_secret_enc, verify_token, webhook_key, connected_at) " +
        "VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9) " +
        "ON CONFLICT (phone_number_id) DO UPDATE SET waba_id = excluded.waba_id, status = excluded.status, " +
        "access_token_enc = excluded.access_token_enc, app_secret_enc = excluded.app_secret_enc, " +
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
  await query(env, "DELETE FROM whatsapp_numbers WHERE business_id = $1 AND is_default", [businessId]);
}
