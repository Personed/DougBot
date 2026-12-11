/**
 * Instinct mode's purchase limit (docs/adr/doug-0080-instinct-mode.md) as the web and the phone show and read it: in
 * reais on screen ("200" or "200,50"), in cents on the server. Empty is no limit: every purchase asks.
 */

/** The limit as the field shows it; "" for none. */
export const reaisOf = (cents: number | null): string =>
  cents === null ? "" : (cents / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

/** What was typed, in cents; null for empty (no limit), undefined when it can't be read or is past R$ 100.000. */
export function centsOf(text: string): number | null | undefined {
  const t = text.trim().replace(/^r\$\s*/i, "");
  if (!t) return null;
  const n = Number(t.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= 100_000 ? Math.round(n * 100) : undefined;
}
