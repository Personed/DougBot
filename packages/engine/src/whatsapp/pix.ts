import { ValidationError } from "../errors";

/**
 * Pix charges as the "copia e cola" code (the BR Code of Brazil's central bank, EMV QR with tag-length-value fields and
 * a CRC at the end). Made here from the number's own key: no bank is called, so nothing here knows whether it was paid.
 */

const PIX_GUI = "br.gov.bcb.pix";
/** An EMV field's longest value: its length has two digits. */
const FIELD_MAX = 99;
/** The central bank's own limit for a key. */
const KEY_MAX = 77;

function cpfValid(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1+$/.test(digits)) return false;
  for (const length of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(digits[i]) * (length + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(digits[length])) return false;
  }
  return true;
}

/**
 * A key as Pix registers it: an email in lower case, a random key with its dashes, a CPF or CNPJ with no punctuation, a
 * phone with `+55`. Eleven bare digits are a CPF when their check digits say so, else a mobile phone.
 */
export function normalizePixKey(raw: string): string {
  const key = raw.trim();
  if (key.includes("@")) return key.toLowerCase();
  const hex = key.replace(/-/g, "").toLowerCase();
  if (/^[0-9a-f]{32}$/.test(hex)) return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const digits = key.replace(/\D/g, "");
  if (key.startsWith("+")) return `+${digits}`;
  if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(key)) return digits;
  // A CNPJ: fourteen places, letters allowed in the first twelve.
  const bare = key.replace(/[.\-/\s]/g, "").toUpperCase();
  if (/^[0-9A-Z]{12}\d{2}$/.test(bare)) return bare;
  if (!/^[\d\s().-]+$/.test(key)) return key;
  if (/^55\d{10,11}$/.test(digits)) return `+${digits}`;
  if (digits.length === 10) return `+55${digits}`;
  if (digits.length === 11) {
    const phone = /[()\s]/.test(key) || (!cpfValid(digits) && digits[2] === "9");
    return phone ? `+55${digits}` : digits;
  }
  return digits;
}

/** CRC-16/CCITT-FALSE (0x1021 from 0xFFFF), four upper case hex digits. */
export function crc16ccitt(payload: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(payload)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

const field = (id: string, value: string) => `${id}${String(value.length).padStart(2, "0")}${value}`;

/** Words as every bank app reads them: plain ASCII, accents taken off, at most `max` places. */
function ascii(text: string, max: number): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, Math.max(0, max))
    .trim();
}

export function buildPixPayload(input: {
  key: string;
  /** In reais. None or 0: whoever pays types it. */
  amount?: number | null;
  description?: string;
  merchantName?: string;
  city?: string;
  txid?: string;
}): {
  brCode: string;
  txid: string;
  key: string;
  amount: number;
  merchantName: string;
  city: string;
  description: string;
} {
  const key = normalizePixKey(input.key);
  if (!key || key.length > KEY_MAX || !/^[\x21-\x7e]+$/.test(key)) throw new ValidationError("Invalid Pix key.");
  const asked = input.amount ?? 0;
  const amount = Math.round((asked + Number.EPSILON) * 100) / 100;
  // A charge whose amount cannot be written must not go out as one with no amount.
  if (!Number.isFinite(asked) || asked < 0 || (asked > 0 && amount === 0) || amount > 9_999_999_999.99) {
    throw new ValidationError("Invalid Pix amount.");
  }
  const merchantName = ascii(input.merchantName ?? "", 25) || "RECEBEDOR";
  const city = ascii(input.city ?? "", 15) || "BRASIL";
  const txid = (input.txid ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***";
  const account = field("00", PIX_GUI) + field("01", key);
  const description = (input.description ?? "").trim();
  const told = ascii(description, FIELD_MAX - account.length - 4);
  const body = [
    field("00", "01"),
    field("26", account + (told ? field("02", told) : "")),
    field("52", "0000"),
    field("53", "986"),
    amount > 0 ? field("54", amount.toFixed(2)) : "",
    field("58", "BR"),
    field("59", merchantName),
    field("60", city),
    field("62", field("05", txid)),
    "6304",
  ].join("");
  return { brCode: body + crc16ccitt(body), txid, key, amount, merchantName, city, description };
}

/** The charge as a message: the code alone on its last line, where a finger can pick it. */
export function formatPixWhatsAppMessage(pix: {
  brCode: string;
  amount: number;
  description: string;
  merchantName: string;
}): string {
  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
    .format(pix.amount)
    .replace(/ /g, " ");
  return [
    "*Pagamento via Pix*",
    ...(pix.description ? [pix.description] : []),
    ...(pix.amount > 0 ? [`Valor: *${money}*`] : []),
    `Recebedor: ${pix.merchantName}`,
    "",
    "Pix copia e cola:",
    "",
    pix.brCode,
  ].join("\n");
}
