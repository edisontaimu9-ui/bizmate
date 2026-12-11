// Pure helpers: BizMate products to Meta catalogue items.

// Meta needs id, title, description, availability, condition, price, link,
// image and brand for every item. Products that cannot satisfy that are skipped
// with a reason the owner can fix.
export function buildItems(products, settings, businessName) {
  const items = [];
  const skipped = [];
  const brand = (settings.brand || businessName || "").trim().slice(0, 100);
  for (const p of products) {
    const name = String(p.name || "").trim();
    if (!p.enabled) { skipped.push({ name, reason: "turned off" }); continue; }
    const price = Number(p.price);
    if (p.price == null || !Number.isFinite(price) || price <= 0) { skipped.push({ name, reason: "no price" }); continue; }
    if (typeof p.image_url !== "string" || !p.image_url.startsWith("https://")) { skipped.push({ name, reason: "no photo" }); continue; }
    items.push({
      id: p.id,
      title: name.slice(0, 150),
      description: (String(p.description || "").trim() || name).slice(0, 5000),
      // F10: a counted product with no stock left is out of stock in Meta too, even if nobody switched it off.
      availability: p.availability === "available" && !(p.stock_qty != null && Number(p.stock_qty) <= 0) ? "in stock" : "out of stock",
      condition: "new",
      price: `${price.toFixed(2)} ${String(p.currency || "MWK").toUpperCase()}`,
      link: settings.website_url,
      image_link: p.image_url,
      brand,
    });
  }
  return { items, skipped };
}

const COLUMNS = ["id", "title", "description", "availability", "condition", "price", "link", "image_link", "brand"];

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;

export function toCsv(items) {
  return [COLUMNS.join(","), ...items.map((it) => COLUMNS.map((c) => csvCell(it[c])).join(","))].join("\n");
}

// The items_batch request entry for one item. UPDATE with allow_upsert creates
// the item when it is new and updates it when it exists.
export function toBatchEntry(it) {
  return {
    method: "UPDATE",
    data: {
      id: it.id,
      title: it.title,
      description: it.description,
      availability: it.availability,
      condition: it.condition,
      price: it.price,
      link: it.link,
      image: [{ url: it.image_link }],
      brand: it.brand,
    },
  };
}
