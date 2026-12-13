# BizMate API v1

Server to server API for one business. Needs the Growth or Business plan.
Machine readable description: `https://api.trybizmate.online/api/v1/openapi.json` (no key needed).

## Keys

In the app: Settings, Developer (API keys), Create key. The key starts with `bzk_` and is shown once.
A key belongs to one business and acts at owner level: it sees full phone numbers and all customers.
Two scopes: `read` and `write` (write includes read).
Keep keys on your server. Never put one in a web page, a mobile app, or a shared sheet.
Lost or leaked: Revoke it in the same card and make a new one.

```
curl -H "Authorization: Bearer $BIZMATE_KEY" https://api.trybizmate.online/api/v1/ping
```

## Answers

- Success: `{ "data": ... }`. Lists also carry `"next_cursor"` (a string, or `null` on the last page).
- Error: `{ "error": "plain sentence", "code": "machine_code" }` with the HTTP status.
- Every answer has `Cache-Control: no-store`.

| Status | Meaning |
|---|---|
| 400 | Bad JSON, bad cursor, missing Idempotency-Key |
| 401 | Missing, wrong or revoked key |
| 403 | Plan has no API, or the key lacks the write scope |
| 404 | Not found (also for another business's ids) |
| 409 | Plan limit reached, request still running, no WhatsApp number connected |
| 413 | Body over 64 KB |
| 422 | A field is not valid |
| 429 | Too many requests, slow down |
| 502 | WhatsApp refused the message |
| 503 | Writes not set up on the server yet |

## Paging

`GET` lists take `limit` (1 to 100, default 50) and `cursor`. Pass `next_cursor` back unchanged.
Lists are newest first. Do not build cursors yourself.

## Writes and Idempotency-Key

Every `POST` and `PATCH` needs the header `Idempotency-Key: <8 to 64 characters>` (letters, digits, `_ . : -`).
Use a new random value for each new change. If a call times out, retry with the same value:
you get the first answer back (header `Idempotent-Replayed: true`) and nothing is done twice.
The same value with a different body gives 422 `idempotency_mismatch`. Values are kept 24 hours.
A call that failed (4xx or 5xx) gives its value back, so you can fix it and retry with the same value.
Browsers are not supported (no CORS for this API). Use a server, Apps Script, Zapier, Make or n8n.

## Test keys

When you create a key you can tick **Test key**. A test key reads your real data like any key, but every write (POST or PATCH) is accepted and dropped: nothing is saved, no message is sent, no webhook fires, and the answer is `200 { "data": { "sandbox": true, "dropped": true } }` with the header `X-BizMate-Sandbox: true`. The write scope, the `Idempotency-Key` header and the JSON body shape are still checked, but the fields are not validated, so a test key proves your wiring, not your data. Use a normal key to see real errors.

## Customers

`GET /api/v1/customers` filters: `phone` (any format), `tag`, `opt_in_status` (`unknown`, `opted_in`, `opted_out`).
`GET /api/v1/customers/{id}`.

`POST /api/v1/customers` creates the customer, or updates it when the phone already exists (201 or 200, `data.created` says which).

```json
{ "phone": "0881234567", "name": "Ann", "tags": ["vip"], "custom_fields": { "city": "Blantyre" },
  "opt_in_status": "opted_in", "opt_in_source": "web form" }
```

- `phone` is required. Malawi numbers starting with 0 get 265. Stored without plus or spaces.
- Update rules: tags are added to the existing ones, `custom_fields` values you send replace the same keys, `name` replaces when you send one.
- `opt_in_status: "opted_in"` only moves `unknown` to `opted_in` (source defaults to `api`). It never undoes an opt out.
  `"opted_out"` always applies. Only set `opted_in` when the customer agreed to messages from you.
- Limits: name 120 characters, 20 tags of 40, 20 custom fields (key 40, value 200).
- Unknown fields are refused with 422.

### External ids (sync with a CRM or other system)

Send `external_ids` to link the customer to its id in another system. Customers show them as `external_ids`.

```json
{ "phone": "0881234567", "name": "Ann Banda", "external_ids": { "hubspot": "5012", "sheets": "row-17" } }
```

- System names use a to z, 0 to 9, - and _ (up to 30). Ids are up to 100 characters. Up to 5 systems per call.
- Find a customer by id: `GET /api/v1/customers?external_system=hubspot&external_id=5012`.
- Matching: the phone first. If no customer has that phone, an id BizMate already holds finds the customer instead.
- Who owns what: BizMate owns the phone and the opt in, so a call that matches by id never changes the phone. The other system owns name and `custom_fields` (values you send replace). An `opted_in` still only moves `unknown`, and `opted_out` always applies.
- One id per system per customer (a new id for the same system replaces the old one). An id that already belongs to a different customer gives 409 `external_id_conflict` and nothing is changed.

## Orders (read only)

`GET /api/v1/orders` (newest first, with `items`) filters: `status`, `payment_status`, `customer_id`.
`GET /api/v1/orders/{id}` takes the order id or the order number (for example `1004`).
Statuses: `draft placed confirmed packed out_for_delivery delivered cancelled`. Payment: `unpaid paid cod refunded`.
Amounts are numbers in the order's `currency`.

## Products

`GET /api/v1/products` filters: `availability`, `type`, `sku`. `GET /api/v1/products/{id}`.
`POST /api/v1/products` and `PATCH /api/v1/products/{id}` (only the fields you send change):

| Field | Rule |
|---|---|
| name | required on create, 1 to 120 characters |
| type | `product` or `service` |
| description | up to 2000 characters |
| price | number 0 or more, or `null`; rounded to 2 decimals |
| currency | 3 letters, for example `MWK` |
| category | up to 60 characters |
| availability | `available` or `unavailable` |
| enabled | `true` or `false` |
| stock_qty | whole number 0 or more, or `null` when you do not count stock |
| sku | up to 60 characters |

Photos cannot be set through the API yet (`image_url` is refused). Add photos in the app.
Creating products stops at your plan's product limit (409).

## Conversations (summary)

`GET /api/v1/conversations` filters: `status` (`assistant`, `human`, `closed`), `customer_id`.
Each item: ids, customer name and phone, channel, status, last message preview and time. Message history is not exposed.

## Send a message

`POST /api/v1/messages`

Name the customer with `customer_id` or `phone` (the customer must already exist), and send `text` or `template`:

```json
{ "phone": "265881234567", "text": "Your order is ready for collection." }
```
```json
{ "customer_id": "...", "template": { "name": "order_update", "variables": ["Ann", "#1004"] } }
```

Rules:
- Never sent to a customer who opted out (422 `opted_out`).
- `text` works only while the customer's 24 hour window is open (they wrote to you in the last 24 hours), on any channel. Otherwise 422 `window_closed`: send a template.
- `template` needs an approved WhatsApp template with plain text variables only: no media header, no unsupported buttons. Give exactly as many `variables` as it has. `language` is optional.
- Outside the 24 hour window a template goes only to customers who are `opted_in` (422 `not_opted_in`).
- Templates are WhatsApp only. Website chat and Telegram chats take `text`.
- The message is kept in the customer's chat (shown as sent by the assistant, source `api`). A customer with no chat gets one.
- 201 answer: `{ "data": { "id", "customer_id", "conversation_id", "channel", "via": "text"|"template", "template", "status": "sent" } }`.
  `sent` means the channel accepted it. Delivery is not confirmed.
- Meta's own template rules and message pricing still apply to your WhatsApp account.
- Daily limit: messages sent from outside systems (this route and inbound hooks together) are capped by plan, 200 a day on Growth and 1000 on Business, resetting at midnight Malawi time. Over it: 429 `daily_limit`.
- Tools that cannot send an API key header can use an inbound hook instead: a private address that takes the same body. See docs/inbound-hooks.md.

## Limits and good habits

- Each key is rate limited. On 429 wait and retry with the same Idempotency-Key.
- Poll lists with `limit=100` and follow `next_cursor`. Orders are newest first, so stop when you reach an order number you already have.
- Webhooks (push instead of poll) come in a later step.
