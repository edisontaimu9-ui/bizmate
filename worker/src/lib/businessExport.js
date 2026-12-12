import { query } from "./db.js";
import { toCsv } from "./csv.js";
import { contactsCsv } from "./contactExport.js";
import { ordersCsvFile, orderLinesCsvFile } from "./orderExport.js";
import { conversationsCsvFile } from "./conversationExport.js";

// I5d: the whole business as a set of CSV files (the page zips them). Owner only. No message text,
// no passwords, keys or tokens: every column is listed by name. Photos and attachments stay links.
const MAX_ROWS = 5000;

async function table(env, businessId, columns, from, where) {
  const found = await query(env, `select ${columns.map((c) => `${c}::text as ${c}`).join(", ")} from ${from} where ${where} = $1::uuid order by created_at limit ${MAX_ROWS + 1}`, [businessId]);
  const rows = found.slice(0, MAX_ROWS);
  return { csv: toCsv(columns, rows.map((r) => columns.map((c) => r[c]))), count: rows.length, truncated: found.length > MAX_ROWS };
}

export async function businessFiles(env, businessId) {
  const parts = [
    ["business.csv", await table(env, businessId, ["name", "description", "location", "phone", "owner_whatsapp_number", "created_at"], "businesses", "id")],
    ["contacts.csv", await contactsCsv(env, businessId)],
    ["orders.csv", await ordersCsvFile(env, businessId)],
    ["order-lines.csv", await orderLinesCsvFile(env, businessId)],
    ["chats.csv", await conversationsCsvFile(env, businessId)],
    ["products.csv", await table(env, businessId, ["id", "type", "name", "description", "category", "sku", "price", "currency", "availability", "enabled", "stock_qty", "image_url", "created_at", "updated_at"], "products", "business_id")],
    ["knowledge.csv", await table(env, businessId, ["id", "type", "question", "answer", "content", "enabled", "file_url", "source_url", "created_at", "updated_at"], "knowledge_items", "business_id")],
  ];
  return parts.map(([name, p]) => ({ name, csv: p.csv, count: p.count, truncated: p.truncated }));
}
