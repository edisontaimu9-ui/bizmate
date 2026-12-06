# Embedded Signup, coexistence and history import (D6 to D8)

Built and switched OFF. Nothing changes for any customer until the two settings in step 4 exist.
Written from Meta's documentation of 2026-12-06. It has never run against real Meta, so expect
to fix small things on the first live test.

## When Meta has approved BizMate as a Tech Provider

1. **Meta App Dashboard > WhatsApp > Configuration** (the same app whose secret is saved on the
   admin WhatsApp page). Callback URL `https://api.trybizmate.online/webhooks/whatsapp`, the verify
   token from the admin page. Subscribe to these fields: `messages`, `account_update`, `history`,
   `smb_app_state_sync`, `smb_message_echoes`.
2. **Facebook Login for Business > Settings > Client OAuth settings**: turn on Client OAuth login,
   Web OAuth login, Enforce HTTPS, Embedded Browser OAuth Login, Strict Mode, Login with the
   JavaScript SDK. Add `trybizmate.online` (and `bizmate-544.pages.dev` for testing) to Allowed
   domains and Valid OAuth redirect URIs.
3. **Facebook Login for Business > Configurations**: create one from the WhatsApp Embedded Signup
   template. Copy its configuration id.
4. In `worker/wrangler.toml` under `[vars]` add `META_APP_ID = "<app id>"` and
   `META_ES_CONFIG_ID = "<configuration id>"`, then git push. (Optional: `META_GRAPH_VERSION`,
   default v25.0.) The Connect with Facebook card appears on the WhatsApp page for owners.
5. Run the SQL block at the end of `db/schema.sql` ("D6 to D8"), one statement per
   `python ~/sql.py "..."` call, before the first connect.

## Live test (use a spare number first)
1. Owner opens the WhatsApp page, taps Connect with Facebook, finishes the flow.
2. The number shows under Connect with Facebook and in Your numbers. Send a message to it, the bot answers.
3. With a number that is on the WhatsApp Business app: tap "I use the WhatsApp Business app", follow
   Meta's steps on the phone, share chat history. Keep the app open. Progress shows on the card.
4. Type a reply in the Business app: it appears in the customer's chat in BizMate and the chat turns
   to a human chat.
5. Imported chats are closed chats with the old messages.

## Known limits
- Meta allows the contacts and history request once per onboarding, within 24 hours.
- Group chats, broadcast lists, edits and deletes are not synced; media from history/echoes is a label.
- At most 4000 history messages per webhook on the Workers Free plan.
- If business tokens from the 60 day template expire, Number health turns red: connect with Facebook again.
