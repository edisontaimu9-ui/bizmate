import { query } from "./db.js";
import { findOrCreateCustomerByIdentity } from "./conversationHelpers.js";
import { mergeCustomers } from "./customerMerge.js";
import { recordActivity } from "./activity.js";
import { getChannel } from "./channels/index.js";
import { normalizePhone } from "./phone.js";

// E5: a person on Telegram shares their own phone number (attach, Contact, "My contact").
// Telegram says whose number it is: only when contact.user_id is the sender's own id is it
// verified, so only then is the profile linked to the WhatsApp profile with that exact number,
// automatically. A number typed into a website form is never treated this way (it is only a
// suggestion for staff). Never throws.
export async function handleSharedContact(env, bot, msg, { chatId, name }) {
  try {
    const c = msg.contact;
    if (!c || !c.phone_number || !msg.from || String(c.user_id) !== String(msg.from.id)) return;
    const phone = normalizePhone(c.phone_number);
    if (phone.length < 7 || phone.length > 15) return;
    const businessId = bot.business_id;

    const tg = await findOrCreateCustomerByIdentity(env, businessId, "telegram", chatId, name);
    await query(
      env,
      "update customers set custom_fields = coalesce(custom_fields, '{}'::jsonb) || jsonb_build_object('phone', $1::text, 'phone_verified', 'telegram') where id = $2 and business_id = $3",
      [phone, tg.id, businessId]
    );

    const wa = await query(env, "select id, name from customers where business_id = $1 and whatsapp_number = $2 and merged_into is null", [businessId, phone]).catch(() => []);
    if (wa[0] && wa[0].id !== tg.id) {
      try {
        const out = await mergeCustomers(env, businessId, wa[0].id, tg.id, { actor: "system", method: "auto_telegram_contact" });
        await recordActivity(env, businessId, "system", "customers_auto_linked", { detail: { merge_id: out.id, name: wa[0].name || null } });
      } catch (err) {
        console.error("Telegram auto link skipped:", err instanceof Error ? err.message : String(err));
      }
    }
    // The same answer whether or not the number was known: it says nothing about other customers.
    await getChannel("telegram").sendText(env, { businessId, to: chatId, text: "Thanks, I saved your number." });
  } catch (err) {
    console.error("Telegram shared contact failed:", err instanceof Error ? err.message : String(err));
  }
}
