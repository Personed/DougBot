import { ValidationError } from "./errors";

/**
 * Shared RFC-4180 CSV utilities with OWASP formula-injection neutralization.
 * Cells beginning (after optional whitespace) with `=`, `+`, `-`, `@`, `\t`, or `\r`
 * are prefixed with `'` on export so spreadsheet tools cannot execute them as formulas.
 */

const FORMULA_TRIGGER = /^[\t\r\n ]*[=+\-@\t\r]/;

export function neutralizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = Array.isArray(value)
    ? value.map((v) => String(v ?? "")).join("; ")
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
  const safe = FORMULA_TRIGGER.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function formatCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [headers.map(neutralizeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(neutralizeCsvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function parseCsvRecords(
  raw: string,
  options: { maxRows?: number; maxBytes?: number } = {},
): { headers: string[]; rows: Record<string, string>[] } {
  const maxRows = options.maxRows ?? 1000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const text = raw.replace(/^\uFEFF/, "");
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new ValidationError("CSV file is too large", "csv.too_large");
  }
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c !== "")) records.push(row);
      row = [];
      if (records.length > maxRows + 1) {
        throw new ValidationError(`CSV exceeds limit of ${maxRows} rows`, "csv.limit");
      }
    } else {
      cell += ch;
    }
  }
  if (inQuotes) {
    throw new ValidationError("Malformed CSV: unclosed quote", "csv.malformed");
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c !== "")) records.push(row);
  }
  if (records.length === 0) {
    throw new ValidationError("CSV has no header row", "csv.empty");
  }
  if (records.length - 1 > maxRows) {
    throw new ValidationError(`CSV exceeds limit of ${maxRows} rows`, "csv.limit");
  }
  const rawHeaders = records[0]!.map((h) => h.trim());
  if (rawHeaders.every((h) => !h)) {
    throw new ValidationError("CSV has empty headers", "csv.headers");
  }
  const headers = rawHeaders.map((h, i) => h || `col_${i + 1}`);
  const outRows: Record<string, string>[] = [];
  for (let r = 1; r < records.length; r++) {
    const line = records[r]!;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]!] = (line[c] ?? "").trim();
    }
    outRows.push(obj);
  }
  return { headers, rows: outRows };
}
