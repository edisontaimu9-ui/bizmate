# PayChangu in BizMate

No real keys, tokens or secrets belong in this file or the repo. Names only.

## Two money flows (never mixed)
- **Plans (G1 to G4):** a business pays BizMate for its plan. BizMate is the merchant. Uses BizMate's own PayChangu key.
- **Orders (G5, G6):** a business's customers pay the business. The business is the merchant, through PayChangu Connect. Money goes to the business's own PayChangu wallet, BizMate never holds it. Uses the business's own access token, stored encrypted. BizMate's key is never used for this, and there is no fallback to it.

Shared between them: only the small HTTP helper `worker/src/lib/paychangu.js` (one host, api.paychangu.com, redirects never followed, 10 s timeout, keys and bodies never logged).

## Worker secrets (Cloudflare dashboard, Settings, Variables and Secrets, type Secret)
| Name | Needed for | Notes |
|---|---|---|
| PAYCHANGU_SECRET_KEY | plans | BizMate's own key. Scopes needed: payment create, payment read, transaction read |
| PAYCHANGU_WEBHOOK_SECRET | plans webhook | from BizMate's PayChangu dashboard, optional |
| PAYCHANGU_MODE | plans | `test` only adds a "Test mode" line on the Billing page |
| PAYCHANGU_CONNECT_CLIENT_ID | orders | client id of the Connect app |
| PAYCHANGU_CONNECT_MODE | orders | `live` for live, anything else (default) is test |
| CREDENTIALS_ENCRYPTION_KEY | orders | base64, 32 random bytes. Encrypts tenant tokens (AES-GCM, context `<business_id>:paychangu_token`) |
| PUBLIC_API_URL, APP_URL | both | optional, defaults https://api.trybizmate.online and https://trybizmate.online. APP_URL must be in ALLOWED_ORIGINS |

Never set a Text variable for these: a Text var set in the dashboard is wiped by a deploy. Use Secrets.

## URLs
| Where | URL | Purpose |
|---|---|---|
| PayChangu dashboard, Settings, webhook | https://api.trybizmate.online/webhooks/paychangu/billing | plan payments, signature header `Signature` = hex HMAC-SHA256 of the raw body with PAYCHANGU_WEBHOOK_SECRET |
| Connect app, redirect URL | https://api.trybizmate.online/connect/paychangu/callback | token comes back here, read once, then redirect |
| Per business (made by BizMate in each Connect link) | https://api.trybizmate.online/webhooks/paychangu/connect/<key> | order payments, signed with that business's own wh_secret |
| Customer return (set per checkout) | /pay/return, /billing/callback, /billing/return | browser redirects only, they never mark anything paid |

If the PayChangu account is also used by another product, check whether its dashboard webhook URL is single per account before replacing it. The webhook is optional for plans: the return page, the Check payment button and the 5 minute tick also verify.

## SQL (run in order, one statement per call)
`grep -v '^--' ~/bizmate/db/<file>.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done`
- g1.sql plans, subscriptions, payment history (backfills a 30 day Business trial)
- g2.sql one open plan payment per business
- g4.sql owner reminder notices
- g4b3.sql AI reply counts per month
- g5.sql payment_accounts, payment_connect_states
- g6.sql payment_transactions (order payments)
- g6c.sql commerce_settings.paychangu_enabled (owner switch, default on)
All are safe to run twice. RLS is on with no policies.

## How a payment is trusted
Nothing is paid or activated from a redirect, a webhook body or a browser. Only a verified transaction counts: GET /verify-payment/<tx_ref> with the right key (BizMate's for plans, the business's token for orders), then check tx_ref, status success, currency, and amount at least the stored one. Amounts always come from the database. Each tx_ref is unique and claimed once by a single conditional statement, so a repeated webhook or double tap changes nothing.

## Tenant onboarding (a business takes online payments)
1. Business must already have a PayChangu account.
2. Owner: Settings, Payments, tap Connect. PayChangu asks to allow BizMate.
3. A BizMate page names the business and asks Connect or Cancel. Tap Connect.
4. Settings shows "Connected". Tap Check connection to test it.
5. Online payment is on by default. Turn it off or on with the button "Online payment" on the same card.
6. Customers: at chat checkout "Pay online now" appears. Staff: open an unpaid MWK order, tap Send payment link.
7. Disconnect only deletes BizMate's copy. Also tap Revoke Access in PayChangu: Settings, Developer, Connect, Connected Apps.

## Test mode
Test or live follows the key (plans) and PAYCHANGU_CONNECT_MODE (orders). In test mode only test payments work and no real money moves. A test-mode connection is not accepted when the Worker is set to live. Reconnect after switching mode. Test with mocks (PGlite behind a fake Neon endpoint, PayChangu mocked at fetch), never real payments.

## Fees (check PayChangu before going live)
- PayChangu may add its own processing fee on top for the payer (a test order of MWK 120,000 charged MWK 123,600). Check the fee setting in the PayChangu dashboard.
- The Connect app can carry a Connect fee. PayChangu's docs say it splits automatically, but do not state whether it is a percentage or fixed, any limits, who bears PayChangu's own fee, whether it is reported per transaction, or payout timing. Ask PayChangu support. BizMate records nothing about commission (G7 not built).

## Troubleshooting
- "Billing is not set up yet" or "Payments connection is not set up yet": SQL not run.
- No Connect button: PAYCHANGU_CONNECT_CLIENT_ID or CREDENTIALS_ENCRYPTION_KEY missing.
- Connection stopped working: the business revoked access or the token expired. Tap Reconnect.
- Customer paid but order still unpaid: the tick sweep verifies pending payments for a day (2 per tick). The customer's return page also verifies. Orders show the history line "Paid online (PayChangu)" once confirmed.
- "Pay online now" missing: not connected, switch off, orders in chat off, or SQL g6 not run.
- No "Send payment link" button: order is paid, cancelled, COD, not MWK, has no chat, or online payment is off.
- Link made but not sent: the 24 hour window is closed and no approved Utility template is set in Order settings. Copy the link from the box and send it yourself.
- Plan payment stays pending: tap Check payment on the Billing page.

## Security
- Tokens and keys only in Worker secrets or encrypted columns. Never in chat, files, logs or the repo.
- Cloudflare invocation logs and traces are off in wrangler.toml because the Connect redirect carries the token in the URL.
- The callback holds the token encrypted for 10 minutes, the owner confirms which business it joins, then it is saved. The token is never returned by any API.
- business_id always comes from the signed-in member, never from a callback or a browser.
- Webhooks: unknown or bad signature gives 401, and the body is only a hint of which tx_ref to verify.
- No card, phone or account numbers are stored. Customer phone and email from PayChangu answers are not kept.
