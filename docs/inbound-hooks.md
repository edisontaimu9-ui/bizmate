# BizMate inbound hooks

An inbound hook is a private web address. When another system (a form, Zapier, Make, your own server) sends a message to it,
BizMate sends that message to one of your customers on WhatsApp (or the customer's other chat channel) and keeps it in the chat.
Needs the Growth or Business plan. Up to 5 hooks per business.

Make a hook in Settings, Developer (inbound hooks) (owner only): give it a name, tap Create hook, copy the address once.
It looks like `https://<your BizMate API host>/hooks/in/bzh_...`. The address is the secret: BizMate stores only a hash of it,
so it cannot be shown again. Lost it? Remove the hook and make a new one. Anything using a removed hook stops working at once.

## Send a message

`POST` the address with a JSON body. No other login or header is needed.

```json
{ "phone": "265881234567", "text": "Your order #1042 is ready.", "idempotency_key": "order-1042-ready" }
```

Name the customer with `phone` (with country code) or `customer_id`, and send either `text` or `template`:

```json
{ "customer_id": "uuid", "template": { "name": "order_ready", "variables": ["1042"], "language": "en" }, "idempotency_key": "order-1042-ready" }
```

The body is the same as `POST /api/v1/messages` (see docs/api.md). The rules are the same too, because both use one piece of code:

- Text goes only inside the 24 hour window (the customer wrote to you in the last 24 hours).
- Outside it only an approved template goes, and only to customers who are opted in. Template variables are positional, up to 10.
- Never to a customer who opted out.
- The customer must already exist (add it with `POST /api/v1/customers` or in Contacts). A hook never creates customers.
- The message is saved in the customer's chat.

## Idempotency (required)

Every call needs a unique value of 8 to 64 characters (letters, digits and `_ . : -`), in the `Idempotency-Key` header, or in the body as
`idempotency_key` for tools that cannot set headers. Use a new value for each new message and the same value when you retry.
Retrying with the same value and the same body returns the first answer with header `Idempotent-Replayed: true` and sends nothing again.
The same value with a different body is refused (422). Values are remembered for 24 hours.

## Answers

Success is `201` with `{ "data": { "id", "customer_id", "conversation_id", "channel", "via": "text" | "template", "template", "status": "sent" } }`.
Errors are `{ "error": "...", "code": "..." }`:

| Status | code | Meaning |
|---|---|---|
| 400 | `bad_json`, `idempotency_key_required` | Body is not a JSON object, or no usable idempotency value |
| 403 | | The plan does not include hooks |
| 404 | `not_found` | Wrong or removed hook address (same answer for both), or `customer_not_found` |
| 409 | `in_progress`, `not_connected`, `templates_unavailable` | Same key still running, no WhatsApp number connected, templates could not be loaded |
| 413 | | Body over 64 KB |
| 422 | `window_closed`, `not_opted_in`, `opted_out`, `template_unavailable`, `template_variables`, `idempotency_mismatch`, `invalid` | The message was refused by a rule above |
| 429 | `rate_limited` | More than 60 calls a minute on one hook. Slow down |
| 429 | `daily_limit` | Your plan's messages a day from outside systems is used up. Resets at midnight, Malawi time |
| 502 | `send_failed` | The channel (Meta) refused or failed. Safe to retry with the same key |

A refused or failed call gives its key back, so you can fix the cause and retry with the same value.

## Daily limit

Each plan allows a number of messages a day from outside systems: 200 on Growth, 1000 on Business. The API (`POST /api/v1/messages`)
and all your hooks share it. It resets at midnight, Malawi time. Settings shows how many are used today. Over the limit the call is
refused with 429 `daily_limit` and nothing is sent. Retry tomorrow with the same Idempotency-Key.

## Counts

Settings shows for each hook: messages sent today, in the last 30 days, how many calls were refused (any refusal after the address was
accepted: bad body, no idempotency value, a sending rule above, the daily limit), and when it was last used.
A wrong or removed address is not counted, and neither are calls over the 60 a minute slow down. Days are counted in Malawi time.

## Record an order or payment (no message)

For a shop BizMate does not import from. The same hook address takes an `event`. It adds a line to the customer's profile
(open one of their chats, "Profile and channels", "From other systems") and, if you ask, a tag. Nothing is sent, no BizMate
order or payment is made or changed, and the daily message limit does not apply.

```json
{ "event": "external.order", "phone": "265881234567", "reference": "WEB-1042", "amount": 15000, "status": "placed", "note": "2 chickens", "tag": "web order", "idempotency_key": "web-order-1042" }
```

| Field | |
|---|---|
| `event` | `external.order` or `external.payment` |
| `phone` or `customer_id` | One of the two. The customer must already exist |
| `reference` | Required. The order or payment number in your system, up to 60 characters |
| `amount` | Optional number, 0 or more |
| `currency` | Optional, 3 letters, MWK if left out |
| `status`, `note` | Optional, up to 40 and 500 characters |
| `tag` | Optional, one tag added to the customer |

Idempotency works as above. Success is `201` with `{ "data": { "id", "customer_id", "event", "reference", "tagged", "recorded": true } }`.
Extra errors: 422 `unknown_event`, `too_many_tags`. Never send card numbers or other payment secrets in `note`.
Settings counts these as "recorded" for the hook (last 30 days).
