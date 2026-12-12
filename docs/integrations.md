# BizMate with Zapier, Make, Pabbly Connect and n8n

No native apps. All four tools talk to BizMate with plain web requests, using three things you already have:

| Direction | BizMate piece | Where to make it |
|---|---|---|
| BizMate tells the tool something happened | Outgoing webhook (docs/webhooks.md) | Settings, Developer (webhooks) |
| The tool sends a WhatsApp message or records an order | Inbound hook (docs/inbound-hooks.md) | Settings, Developer (inbound hooks) |
| The tool adds or reads customers, orders, products | API key (docs/api.md) | Settings, Developer (API keys) |

Needs the Growth or Business plan. A Postman collection with every call is in `docs/bizmate.postman_collection.json`.
These recipes were written from each tool's public behaviour and BizMate's own docs. The BizMate side is tested; the screens in each tool change, so the names below are the ones to look for, not a promise of the layout. Test with your own number first.

## Rules that apply to every recipe

- Webhook events reach the tool within about 5 minutes, not instantly. Say so to your team.
- Each event has an `id`. Retries can deliver it twice. If the next step writes money or sends a message, dedupe on `id` (for a message use it inside the `idempotency_key`).
- The tool's own address (Zapier, Make, Pabbly, n8n) is the secret. Never share it. These tools do not check `BizMate-Signature`; if you need that, use n8n with a Code node (see the end).
- The tool must answer 2xx within 10 seconds. All four do by default.
- A message needs `phone` or `customer_id` of a customer that already exists. Text only inside the 24 hour window; outside it only an approved template to an opted in customer.
- Use a fresh `idempotency_key` of 8 to 64 characters for each new message, the same one when you retry.

## Recipe 1: new order into any app (BizMate to the tool)

Events: `order.created`, `order.status_changed`, `order.paid`. Fields in `data`: `id, order_no, status, payment_status, payment_method, total, currency, customer_name, customer_phone, channel, created_at`. Line items: `GET /api/v1/orders/{id}`.

Do this once per tool:
1. In the tool, make a catch address (below) and copy it.
2. BizMate, Settings, Developer (webhooks): paste it, choose the events, Add address, Send test.
3. The tool shows the test (`type` is `webhook.test`). Use it to map fields, then place a test order.

| Tool | Catch address | Then add |
|---|---|---|
| Zapier | Trigger: Webhooks by Zapier, Catch Hook (a paid Zapier feature) | Any app action, map `data` fields |
| Make | Module: Webhooks, Custom webhook | Any module, map `data` fields |
| Pabbly Connect | Trigger: Webhook by Pabbly, Catch Webhook | Any app action |
| n8n | Node: Webhook, method POST, Respond: Immediately. Use the Production URL, not the Test URL, when you switch the workflow on | Any node |

Filter on `type` if you chose several events (for example only `order.paid`).

## Recipe 2: web form lead to a WhatsApp message (the tool to BizMate)

Two steps, because a message needs an existing customer.

Step 1, add the customer: `POST https://api.trybizmate.online/api/v1/customers`
Headers: `Authorization: Bearer <write key>`, `Idempotency-Key: form-<submission id>`, `Content-Type: application/json`
Body: `{ "phone": "<phone>", "name": "<name>", "tags": ["web form"] }`
Add `"opt_in_status": "opted_in", "opt_in_source": "web form"` only if the form has a clear consent box the person ticked.

Step 2, send the message: `POST <your inbound hook address>`
Body: `{ "phone": "<phone>", "text": "Thanks <name>, we got your request.", "idempotency_key": "form-msg-<submission id>" }`

A new lead has not written to you, so there is no open 24 hour window: text will be refused with `window_closed`. Use a template instead, and only for opted in customers:
`{ "phone": "<phone>", "template": { "name": "<approved template>", "variables": ["<name>"] }, "idempotency_key": "form-msg-<submission id>" }`

| Tool | Step module |
|---|---|
| Zapier | Webhooks by Zapier, POST. Payload Type: Json. Put the fields in Data. Header rows for the key |
| Make | HTTP, Make a request. Method POST, Body type Raw, Content type JSON, paste the JSON |
| Pabbly Connect | API by Pabbly, Execute API Request. Method POST, JSON body, headers for the key |
| n8n | HTTP Request. Method POST, Send Body on, JSON, headers for the key |

Check the answer: `201` and `"status": "sent"`. `422` with a `code` tells you which rule refused it (docs/inbound-hooks.md).

## Recipe 3: paid order into accounting (BizMate to the tool)

Use Recipe 1 with the single event `order.paid`. Map: `data.order_no` to the invoice or receipt number, `data.total` and `data.currency` to the amount, `data.customer_name` and `data.customer_phone` to the contact, `data.paid_via` (`online` or `staff`) and `data.reference` to the payment note, and the event `id` to a unique field. Before creating a record, look it up by the event `id` and stop if it exists. BizMate does not create accounting records and keeps no copy of what the tool wrote.

## Recipe 4: orders from another shop recorded on the customer (the tool to BizMate)

For a shop BizMate does not import from. The inbound hook takes an `event` and adds a line to the customer's profile ("Profile and channels", "From other systems"). Nothing is sent. No BizMate order or payment is made.

`POST <your inbound hook address>`
`{ "event": "external.order", "phone": "<phone>", "reference": "<order number>", "amount": 15000, "currency": "MWK", "status": "placed", "tag": "web order", "idempotency_key": "web-order-<order number>" }`
The customer must exist (Recipe 2 step 1). Use `external.payment` for payments.

## n8n only: check the signature

In the Webhook node switch on Options, Raw Body. In a Code node:

```js
const crypto = require("crypto");
const secret = "whsec_...";                      // the secret BizMate showed once
const raw = $input.first().binary?.data ? Buffer.from($input.first().binary.data.data, "base64").toString("utf8") : JSON.stringify($input.first().json.body);
const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec($input.first().json.headers["bizmate-signature"] || "");
if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 300) throw new Error("bad signature");
const want = crypto.createHmac("sha256", secret).update(m[1] + "." + raw).digest("hex");
if (want !== m[2]) throw new Error("bad signature");
return $input.all();
```

Untested against a live n8n. Rebuilding the body with `JSON.stringify` can differ from the bytes BizMate signed, so prefer Raw Body, and test with Send test before relying on it. Needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto` on a self hosted n8n.
