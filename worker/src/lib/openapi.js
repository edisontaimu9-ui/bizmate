// I2: the OpenAPI 3.0 description of /api/v1, built from the route list in routes/apiV1.js so a route
// cannot exist without an entry here (a test compares them). Served at /api/v1/openapi.json.
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const idParam = { name: "id", in: "path", required: true, schema: { type: "string" } };
const paging = [
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
  { name: "cursor", in: "query", description: "next_cursor from the previous page, unchanged", schema: { type: "string" } },
];
const q = (name, schema, description) => ({ name, in: "query", schema, ...(description ? { description } : {}) });
const idem = { name: "Idempotency-Key", in: "header", required: true, description: "8 to 64 characters. New value per new change, same value when retrying.", schema: { type: "string", minLength: 8, maxLength: 64 } };
const list = (schema) => ({ type: "object", properties: { data: { type: "array", items: ref(schema) }, next_cursor: { type: "string", nullable: true } } });
const one = (schema, extra = {}) => ({ type: "object", properties: { data: { ...ref(schema), ...extra } } });
const ok = (schema) => ({ description: "OK", content: { "application/json": { schema } } });
const errs = { 401: { description: "Missing or invalid key" }, 403: { description: "Plan or scope not allowed" }, 429: { description: "Too many requests" } };

const DOCS = {
  "GET /api/v1/customers": { summary: "List customers", parameters: [...paging, q("phone", { type: "string" }, "Exact number, any format"), q("tag", { type: "string" }), q("opt_in_status", { type: "string", enum: ["unknown", "opted_in", "opted_out"] }), q("external_system", { type: "string" }, "With external_id: the customer holding that id in that system"), q("external_id", { type: "string" })], responses: { 200: ok(list("Customer")) } },
  "POST /api/v1/customers": { summary: "Create or update a customer by phone (or by a held external id)", requestBody: "CustomerInput", responses: { 200: ok(one("Customer")), 201: ok(one("Customer")) } },
  "GET /api/v1/customers/{id}": { summary: "One customer", parameters: [idParam], responses: { 200: ok(one("Customer")), 404: { description: "Not found" } } },
  "GET /api/v1/orders": { summary: "List orders, newest first", parameters: [...paging, q("status", { type: "string" }), q("payment_status", { type: "string" }), q("customer_id", { type: "string" })], responses: { 200: ok(list("Order")) } },
  "GET /api/v1/orders/{id}": { summary: "One order, by id or by order number", parameters: [idParam], responses: { 200: ok(one("Order")), 404: { description: "Not found" } } },
  "GET /api/v1/products": { summary: "List products and services", parameters: [...paging, q("availability", { type: "string", enum: ["available", "unavailable"] }), q("type", { type: "string", enum: ["product", "service"] }), q("sku", { type: "string" })], responses: { 200: ok(list("Product")) } },
  "POST /api/v1/products": { summary: "Create a product or service", requestBody: "ProductInput", responses: { 201: ok(one("Product")), 409: { description: "Plan limit reached" } } },
  "GET /api/v1/products/{id}": { summary: "One product", parameters: [idParam], responses: { 200: ok(one("Product")), 404: { description: "Not found" } } },
  "PATCH /api/v1/products/{id}": { summary: "Change a product (price, stock, availability and more)", parameters: [idParam], requestBody: "ProductInput", responses: { 200: ok(one("Product")), 404: { description: "Not found" } } },
  "GET /api/v1/conversations": { summary: "Conversation summaries (no message text)", parameters: [...paging, q("status", { type: "string", enum: ["assistant", "human", "closed"] }), q("customer_id", { type: "string" })], responses: { 200: ok(list("Conversation")) } },
  "POST /api/v1/messages": { summary: "Send a message: text inside 24 hours, an approved template outside", requestBody: "MessageInput", responses: { 201: ok({ type: "object", properties: { data: ref("MessageSent") } }), 422: { description: "Window closed, opted out, template problem" }, 502: { description: "The channel refused it" } } },
};

const schemas = {
  Customer: { type: "object", properties: { id: { type: "string" }, phone: { type: "string", nullable: true }, name: { type: "string", nullable: true }, tags: { type: "array", items: { type: "string" } }, custom_fields: { type: "object", additionalProperties: { type: "string" } }, opt_in_status: { type: "string", enum: ["unknown", "opted_in", "opted_out"] }, opt_in_at: { type: "string", nullable: true }, opt_in_source: { type: "string", nullable: true }, opted_out_at: { type: "string", nullable: true }, first_seen_at: { type: "string" }, last_message_at: { type: "string", nullable: true }, external_ids: { type: "object", additionalProperties: { type: "string" } }, created: { type: "boolean", description: "Only on POST" } } },
  CustomerInput: { type: "object", required: ["phone"], properties: { phone: { type: "string" }, name: { type: "string" }, tags: { type: "array", items: { type: "string" } }, custom_fields: { type: "object", additionalProperties: { type: "string" } }, opt_in_status: { type: "string", enum: ["unknown", "opted_in", "opted_out"] }, opt_in_source: { type: "string" }, external_ids: { type: "object", additionalProperties: { type: "string" }, description: "Ids in other systems, e.g. {\"hubspot\": \"123\"}. Up to 5 systems." } } },
  OrderItem: { type: "object", properties: { line: { type: "integer" }, product_id: { type: "string", nullable: true }, name: { type: "string" }, sku: { type: "string" }, unit_price: { type: "number" }, qty: { type: "integer" }, line_total: { type: "number" } } },
  Order: { type: "object", properties: { id: { type: "string" }, order_no: { type: "integer" }, status: { type: "string" }, payment_status: { type: "string" }, payment_method: { type: "string" }, subtotal: { type: "number" }, total: { type: "number" }, currency: { type: "string" }, customer_id: { type: "string", nullable: true }, customer_name: { type: "string" }, customer_phone: { type: "string" }, delivery_address: { type: "string" }, note: { type: "string" }, tracking_note: { type: "string" }, channel: { type: "string" }, source: { type: "string" }, created_at: { type: "string" }, updated_at: { type: "string" }, items: { type: "array", items: ref("OrderItem") } } },
  Product: { type: "object", properties: { id: { type: "string" }, type: { type: "string" }, name: { type: "string" }, description: { type: "string" }, price: { type: "number", nullable: true }, currency: { type: "string" }, category: { type: "string" }, availability: { type: "string" }, enabled: { type: "boolean" }, image_url: { type: "string", nullable: true }, stock_qty: { type: "integer", nullable: true }, sku: { type: "string" }, created_at: { type: "string" }, updated_at: { type: "string" } } },
  ProductInput: { type: "object", description: "name is required on create", properties: { name: { type: "string" }, type: { type: "string", enum: ["product", "service"] }, description: { type: "string" }, price: { type: "number", nullable: true }, currency: { type: "string" }, category: { type: "string" }, availability: { type: "string", enum: ["available", "unavailable"] }, enabled: { type: "boolean" }, stock_qty: { type: "integer", nullable: true }, sku: { type: "string" } } },
  Conversation: { type: "object", properties: { id: { type: "string" }, customer_id: { type: "string" }, customer_name: { type: "string", nullable: true }, customer_phone: { type: "string", nullable: true }, channel: { type: "string" }, status: { type: "string" }, last_message_preview: { type: "string" }, last_message_at: { type: "string", nullable: true }, created_at: { type: "string" } } },
  MessageInput: { type: "object", description: "Name the customer with customer_id or phone, and send text or template", properties: { customer_id: { type: "string" }, phone: { type: "string" }, text: { type: "string", maxLength: 4096 }, template: { type: "object", properties: { name: { type: "string" }, language: { type: "string" }, variables: { type: "array", items: { type: "string" } } }, required: ["name"] } } },
  MessageSent: { type: "object", properties: { id: { type: "string", nullable: true }, customer_id: { type: "string" }, conversation_id: { type: "string", nullable: true }, channel: { type: "string" }, via: { type: "string", enum: ["text", "template"] }, template: { type: "string", nullable: true }, status: { type: "string" } } },
  Error: { type: "object", properties: { error: { type: "string" }, code: { type: "string" } } },
};

export function buildOpenApi(routes) {
  const paths = {};
  for (const [method, pattern, , scope] of routes) {
    const path = pattern.replace(/:([a-z]+)/g, "{$1}");
    const d = DOCS[`${method} ${path}`];
    if (!d) throw new Error(`No OpenAPI entry for ${method} ${path}`);
    const op = { summary: d.summary, description: `Needs the ${scope} scope.`, security: [{ bearerKey: [] }], parameters: [...(d.parameters || []), ...(scope === "write" ? [idem] : [])], responses: { ...d.responses, ...errs } };
    if (d.requestBody) op.requestBody = { required: true, content: { "application/json": { schema: ref(d.requestBody) } } };
    (paths[path] = paths[path] || {})[method.toLowerCase()] = op;
  }
  return {
    openapi: "3.0.3",
    info: { title: "BizMate API", version: "v1", description: "Server to server API for one business. Send the key as Authorization: Bearer bzk_... . Answers are { data } or { error, code }. Do not put the key in a browser or a mobile app." },
    servers: [{ url: "https://api.trybizmate.online" }],
    components: { securitySchemes: { bearerKey: { type: "http", scheme: "bearer" } }, schemas },
    paths,
  };
}
