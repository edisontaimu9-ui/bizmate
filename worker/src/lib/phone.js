// Canonical WhatsApp number: digits only, with country code, no plus or spaces.
// Meta sends numbers this way (for example 265881234567). Malawi local numbers
// such as 0881234567 get the 265 country code.
const DEFAULT_COUNTRY_CODE = "265";

export function normalizePhone(input) {
  let digits = String(input ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith("0")) {
    digits = DEFAULT_COUNTRY_CODE + digits.slice(1);
  }
  return digits;
}
