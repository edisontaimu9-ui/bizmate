# BizMate API changelog

Version v1. Changes so far only add things: no field, route or event has been removed or renamed. A breaking change would get a new version in the path (/api/v2).

## 2026-12-13
- Customers: `external_ids` on create and update, `external_system` and `external_id` filters, `external_ids` on every customer. A 409 `external_id_conflict` when an id belongs to another customer.
- Webhooks: new event `customer.updated`. Tick it on each address that should get it.
- Keys: each key has a request log in Settings (last 100 calls, no bodies).
- Keys: test keys. Writes are accepted and dropped, header `X-BizMate-Sandbox: true`.
- Inbound hook URLs and plan daily cap for external messages (see inbound-hooks.md).
- Recipes for Zapier, Make, Pabbly Connect, n8n and Google Sheets (integrations.md, google-sheets.md) and a Postman collection.

## 2026-12-12
- Public API v1: customers, orders, products, conversations, messages, OpenAPI file at /api/v1/openapi.json.
- Outgoing webhooks with signature, retries and a delivery log (webhooks.md).
- API keys with read and write scopes.
