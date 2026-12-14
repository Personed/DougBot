/** The alphabet of device codes (no 0/O, 1/I/L). */
const CODE_RE = /[^ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g;

/** "k7q·4zp", "K7Q-4ZP " → "K7Q4ZP" (what the API takes). */
export const normalizeUserCode = (raw: string) => raw.toUpperCase().replace(CODE_RE, "").slice(0, 12);

/** "K7Q4ZP" → "K7Q·4ZP", shown on both sides only to compare. */
export function formatUserCode(raw: string): string {
  const code = normalizeUserCode(raw);
  if (code.length < 4) return code;
  const half = Math.ceil(code.length / 2);
  return `${code.slice(0, half)}·${code.slice(half)}`;
}
