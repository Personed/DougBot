import { booleanFromText, booleanText, errorFromText, errorText, type SheetLocale } from "@talos/live/spreadsheet";

/** A number as English writes it ("1,234.5", "-12%", "R$ 1,234.00", "(7.25)"): its digits, signs and symbols. */
const EN_NUMBER = /^([^\d\s.,+\-−(]{0,4}\s?)?([(+\-−]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([)%]?)(\s?[^\d\s.,]{0,4})?$/;

/**
 * A cell's text from the preview (the server writes it as English shows it) as the reader's language shows it: a
 * number's separators ("1,234.5" → "1.234,5" in Portuguese), TRUE and FALSE, and errors ("#N/A" → "#N/D"). Dates and
 * words stay as they are.
 */
export function relocalize(text: string, locale: SheetLocale): string {
  const shown = text.trim();
  if (!shown) return text;
  const error = errorFromText(shown);
  if (error) return errorText(error, locale);
  const bool = booleanFromText(shown);
  if (bool !== null && /^(true|false)$/i.test(shown)) return booleanText(bool, locale);
  if (locale.decimal === "." && locale.group === ",") return text;
  const m = EN_NUMBER.exec(shown);
  if (!m) return text;
  const [, before = "", sign = "", whole = "", fraction = "", after = "", tail = ""] = m;
  const digits = whole.replace(/,/g, locale.group);
  const decimals = fraction ? `${locale.decimal}${fraction.slice(1)}` : "";
  return `${before}${sign}${digits}${decimals}${after}${tail}`;
}
