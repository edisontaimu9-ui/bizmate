import { query, selectOne, updateOne } from "./db.js";
import { getAccessTokenForBusiness } from "./credentials.js";
import { syncBlock } from "./catalogGuard.js";
import { buildItems, toBatchEntry } from "./catalogItems.js";
import { graphPost } from "../routes/catalog.js";

// F10: keeps the Meta catalogue up to date by itself (own Meta app numbers only; a shared number keeps the
// CSV). One business per tick. Sends the products that changed since they were last sent (a product
// counts as changed when its updated_at is newer than meta_synced_at, and a stock change touches
// updated_at), removes the products that were turned off or deleted, and leaves the rest alone.
// A failure is written on catalog_settings.auto_sync_error and retried after 15 minutes. Never throws.

const BATCH = 500;

const CANDIDATES =
  "select cs.business_id from catalog_settings cs " +
  "where cs.auto_sync and cs.catalog_id <> '' and cs.website_url <> '' and (cs.auto_sync_retry_at is null or cs.auto_sync_retry_at <= now()) and (" +
  "exists (select 1 from products p where p.business_id = cs.business_id and p.enabled and p.price > 0 and p.image_url like 'https://%' and p.updated_at > coalesce(p.meta_synced_at, 'epoch'::timestamptz)) " +
  "or exists (select 1 from products p where p.business_id = cs.business_id and p.meta_synced_at is not null and not p.enabled) " +
  "or exists (select 1 from catalog_removals r where r.business_id = cs.business_id)) " +
  "order by cs.last_synced_at nulls first limit $1::int";

async function fail(env, businessId, message, minutes) {
  await query(env, "update catalog_settings set auto_sync_error = $2::text, auto_sync_retry_at = now() + ($3::int * interval '1 minute') where business_id = $1::uuid", [businessId, String(message).slice(0, 300), minutes]).catch(() => {});
}

async function syncOne(env, businessId) {
  const startedAt = new Date().toISOString();
  const settings = await selectOne(env, "catalog_settings", { business_id: businessId });
  const account = await selectOne(env, "whatsapp_accounts", { business_id: businessId });
  const blocked = await syncBlock(env, account);
  if (blocked) return fail(env, businessId, blocked, 24 * 60);
  let token;
  try {
    token = await getAccessTokenForBusiness(env, businessId);
  } catch {
    return fail(env, businessId, "Connect WhatsApp first so there is an access token to use.", 60);
  }
  const business = await selectOne(env, "businesses", { id: businessId });
  const changed = await query(
    env,
    "select * from products where business_id = $1::uuid and enabled and price > 0 and image_url like 'https://%' and updated_at > coalesce(meta_synced_at, 'epoch'::timestamptz) order by updated_at limit $2::int",
    [businessId, BATCH]
  );
  const offs = await query(env, "select id from products where business_id = $1::uuid and meta_synced_at is not null and not enabled limit $2::int", [businessId, BATCH]);
  const tomb = await query(env, "select product_id from catalog_removals where business_id = $1::uuid limit $2::int", [businessId, BATCH]);
  const { items } = buildItems(changed, settings, business && business.name);
  const entries = [
    ...items.map(toBatchEntry),
    ...[...offs.map((o) => o.id), ...tomb.map((t) => t.product_id)].map((id) => ({ method: "DELETE", data: { id } })),
  ];
  let problems = 0;
  try {
    for (let i = 0; i < entries.length; i += BATCH) {
      const data = await graphPost(env, token, `${settings.catalog_id}/items_batch`, {
        item_type: "PRODUCT_ITEM",
        allow_upsert: "true",
        requests: JSON.stringify(entries.slice(i, i + BATCH)),
      }, "automatic catalogue update");
      for (const v of data?.validation_status || []) if (v?.errors?.length) problems++;
    }
  } catch (err) {
    return fail(env, businessId, err instanceof Error ? err.message : String(err), 15);
  }
  if (items.length) await query(env, "update products set meta_synced_at = $2::timestamptz where business_id = $1::uuid and id = any($3::uuid[])", [businessId, startedAt, items.map((i) => i.id)]);
  if (offs.length) await query(env, "update products set meta_synced_at = null where business_id = $1::uuid and id = any($2::uuid[])", [businessId, offs.map((o) => o.id)]);
  if (tomb.length) await query(env, "delete from catalog_removals where business_id = $1::uuid and product_id = any($2::uuid[])", [businessId, tomb.map((t) => t.product_id)]);
  const removed = offs.length + tomb.length;
  await updateOne(env, "catalog_settings", { business_id: businessId }, {
    last_synced_at: new Date().toISOString(),
    last_sync_summary: `Automatic: sent ${items.length}${removed ? `, removed ${removed}` : ""}${problems ? `, ${problems} rejected by Meta` : ""}.`,
    auto_sync_error: "",
    auto_sync_retry_at: null,
  });
}

export async function runCatalogAutoSync(env, limit = 1) {
  let rows = [];
  try {
    rows = await query(env, CANDIDATES, [Math.max(1, Math.floor(limit))]);
  } catch (err) {
    console.error("catalogue auto sync lookup failed", err instanceof Error ? err.message : String(err));
    return 0;
  }
  for (const r of rows) {
    try {
      await syncOne(env, r.business_id);
    } catch (err) {
      console.error("catalogue auto sync failed", err instanceof Error ? err.message : String(err));
      await fail(env, r.business_id, "Something went wrong during the automatic update.", 15);
    }
  }
  return rows.length;
}
