// Fills {{name}} and {{field:key}} in a saved reply from the customer.
// No name gives "there", a missing field gives nothing.
export function fillSavedReply(text, customer) {
  let fields = customer && customer.custom_fields;
  if (typeof fields === "string") {
    try { fields = JSON.parse(fields); } catch { fields = null; }
  }
  if (!fields || typeof fields !== "object") fields = {};
  const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  return String(text ?? "")
    .replace(/\{\{\s*(name|field\s*:\s*[^}]+?)\s*\}\}/gi, (m, what) => {
      if (/^name$/i.test(what)) return clean(customer && customer.name, 120) || "there";
      const key = what.replace(/^field\s*:\s*/i, "").trim().toLowerCase();
      const hit = Object.keys(fields).find((k) => k.trim().toLowerCase() === key);
      return hit === undefined ? "" : clean(fields[hit], 200);
    })
    .replace(/ {2,}/g, " ")
    .trim();
}
