# BizMate outgoing webhooks

BizMate calls your server when something happens in your business. Needs the Growth or Business plan.
Set up in Settings, Developer (webhooks) (owner only): add an address, copy the secret once, choose events, Send test, read the delivery log, switch off or remove.
The owner routes below are what that card calls.
Up to 5 addresses per business.

## What is sent

`POST` to your address, JSON body:

```json
{ "id": "event uuid", "type": "order.created", "created_at": "2026-12-12T12:00:00.000Z", "data": { } }
```

Headers: `BizMate-Event` (the type), `BizMate-Delivery` (id of this delivery, the same on every retry),
`BizMate-Signature`, `Content-Type: application/json`, `User-Agent: BizMate-Webhooks/1`.
`id` is the same for every address that gets the event. Use it to ignore repeats: retries can deliver an event twice.

## Events

| Type | When | data |
|---|---|---|
| `customer.created` | A new customer appears (first chat message, added in Contacts, or created through the API). Not for bulk imports. | `id, phone, name, source` (`chat`, `contacts`, `api`) |
| `customer.updated` | A customer's name, tags, custom fields or opt in changes (edited in Contacts, or through the API when something really changed). Not for bulk imports, chat activity or automation rules. | `id, phone, name, tags, custom_fields, opt_in_status, source` (`contacts`, `api`). Changes you make through the API also send this event to your own address (`source` is `api`): ignore those, or you will loop. |
| `message.received` | A customer message arrives | `message_id, conversation_id, customer_id, channel, text` (first 1000 characters) |
| `handoff.requested` | A chat goes to a person | `conversation_id, customer_id, channel, reason` (`assistant`, `keyword_rule`, `cart`, `assistant_off`) |
| `lead.captured` | A lead flow finishes with a hot or warm score | `customer_id, conversation_id, flow, score, status, answers, first_source, campaign` (`first_source`: `whatsapp_ad`, `website`, `telegram_link`, `direct` or null; `campaign`: ad id or headline, website utm_campaign, Telegram start code, or null) |
| `order.created` | An order is placed (chat, catalogue or staff) | order fields below |
| `order.status_changed` | An order moves to a new status | order fields and `previous_status` |
| `order.paid` | An order is paid online or marked paid by staff | order fields, `paid_via` (`online`, `staff`), `reference` |

Order fields: `id, order_no, status, payment_status, payment_method, total, currency, customer_id, customer_name, customer_phone, channel, source, created_at`.
Phone numbers are full numbers. No tokens, keys or card data are ever sent.
Order line items are not in the event: fetch them with `GET /api/v1/orders/{id}`.

Events for a business that has no address for them cost nothing and are dropped.

## Check the signature

The secret (`whsec_...`) is shown once when you add the address. Keep it on your server.
Header: `BizMate-Signature: t=<unix seconds>,v1=<hex>`.
Compute HMAC-SHA256 with the secret over the text `<t>.<raw body>` and compare with `v1` (constant time).
Reject if `t` is more than 5 minutes old. Verify the raw body, before you parse it.

```js
const crypto = require("crypto");
function valid(secret, header, rawBody) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header || "");
  if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 300) return false;
  const want = crypto.createHmac("sha256", secret).update(m[1] + "." + rawBody).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(m[2]));
}
```

## Delivery, retries, timing

- Answer with any 2xx within 10 seconds. Anything else counts as failed. Redirects are not followed. One exception: an address on `script.google.com` (a Google Apps Script web app) may answer with the 302 hand-off to `script.googleusercontent.com`; that counts as delivered and is still not followed. See docs/google-sheets.md.
- Deliveries go out from BizMate's 5 minute schedule, so an event reaches you within about 5 minutes, not instantly.
- A failed delivery is tried again after 5 minutes, 30 minutes, 2 hours and 12 hours: 5 tries over about 14 hours, then it is marked failed.
- 20 failed attempts in a row switch the address off (the owner gets a notification). Fix your server, then switch it on again. A success resets the count.
- At most 500 deliveries wait per address. Delivery records are kept 7 days.
- The address must be https on the standard port with a public host name (no IP addresses, no local or internal names).

## Owner routes (Firebase login, owner only)

| Route | Does |
|---|---|
| `GET /api/developer/webhooks` | Addresses, plan flag, list of events |
| `POST /api/developer/webhooks` `{ url, events?, description? }` | Add (events default to all). Returns `created.secret` once |
| `PATCH /api/developer/webhooks/{id}` `{ enabled?, events?, description? }` | Change, switch on (resets the count) or off |
| `DELETE /api/developer/webhooks/{id}` | Remove, with its log |
| `POST /api/developer/webhooks/{id}/test` | Send a signed `webhook.test` now. Not retried, not counted toward switching off |
| `GET /api/developer/webhooks/{id}/deliveries` | Last 25 deliveries (type, status, attempts, last answer) |

## Automation rules: call webhook

The owner can add a rule on the Automation rules page that calls one saved address when something happens (Business plan). The event type is `automation.triggered`, signed like every other event, sent within about 5 minutes, with the same retries. `data` holds `rule_id`, `trigger` (the event name), `customer_id` and `event` (that event's data). It works even if the address is not subscribed to the trigger event. An address that is subscribed too gets both.
