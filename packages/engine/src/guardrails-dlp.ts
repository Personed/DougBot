/**
 * Guardrails' pure checks (ADR doug-0136): data-loss prevention over text and tool inputs, the domain policy, the
 * outbound recipient policy and the mandatory approvals. Nothing here reads a database or another module of the
 * engine: the Tool Gateway hands each check what it knows and acts on the verdict, so every rule is a plain
 * function the tests hold.
 *
 * The types mirror `guardrails.ts` structurally (kept apart so this file never depends on the settings' storage).
 */

import { backstageVerdict, badActorCode, type CommandScope, secretRead } from "@talos/adapters";

export type DlpMode = "off" | "audit" | "approve" | "block" | "redact";
export type DlpScope = "outbound" | "all_tools";
export type CodeExecApprovalScope = "all" | "host_and_risky";
export type DlpDetectorId = "cpf" | "cnpj" | "creditCard" | "email" | "phoneBr" | "pixKey" | "customTerm";
export type DomainPolicyMode = "off" | "denylist" | "allowlist";
export type MandatoryApprovalCategory =
  | "external_send"
  | "delete"
  | "deploy"
  | "code_exec"
  | "browser_act"
  | "financial";

export interface DlpDetectorsConfig {
  cpf: boolean;
  cnpj: boolean;
  creditCard: boolean;
  email: boolean;
  phoneBr: boolean;
  pixKey: boolean;
}

export interface DlpConfig {
  mode: DlpMode;
  detectors: DlpDetectorsConfig;
  customTerms: string[];
  scope: DlpScope;
}

export interface DlpFinding {
  detector: DlpDetectorId;
  count: number;
  /** At most `DLP_SAMPLES_PER_DETECTOR` distinct samples, each masked by `maskDlpSample`: never the raw value. */
  samplesMasked: string[];
}

export interface DlpScanResult {
  matched: boolean;
  findings: DlpFinding[];
  redacted: string;
}

export interface DlpInputScanResult {
  matched: boolean;
  findings: DlpFinding[];
  redactedInput: Record<string, unknown>;
}

export const DLP_SAMPLES_PER_DETECTOR = 3;
/** How deep `scanDlpInput` walks objects and arrays; a deeper value is scanned as its JSON text (see there). */
export const DLP_MAX_DEPTH = 10;

/** The order findings are listed in, and who wins when two detectors claim overlapping text (first wins). */
export const DLP_DETECTORS: readonly DlpDetectorId[] = [
  "customTerm",
  "pixKey",
  "email",
  "cnpj",
  "cpf",
  "creditCard",
  "phoneBr",
];

export const DLP_PLACEHOLDERS: Record<DlpDetectorId, string> = {
  cpf: "[REDACTED:CPF]",
  cnpj: "[REDACTED:CNPJ]",
  creditCard: "[REDACTED:CARTAO]",
  email: "[REDACTED:EMAIL]",
  phoneBr: "[REDACTED:TELEFONE]",
  pixKey: "[REDACTED:PIX]",
  customTerm: "[REDACTED:TERMO]",
};

// ---------------------------------------------------------------------------------------------------------------
// Checksums
// ---------------------------------------------------------------------------------------------------------------

const onlyDigits = (s: string) => s.replace(/\D/g, "");
const allSame = (digits: string) => /^(\d)\1*$/.test(digits);

/** Mod-11 check digit as CPF and CNPJ compute it: remainder below 2 gives 0, else 11 minus it. */
function mod11(digits: string, weights: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) sum += Number(digits[i]) * (weights[i] as number);
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/** A CPF's 11 digits with both check digits right; a run of one repeated digit is never one. */
export function isValidCpf(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || allSame(digits)) return false;
  const first = mod11(digits, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (first !== Number(digits[9])) return false;
  return mod11(digits, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(digits[10]);
}

const CNPJ_W1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const CNPJ_W2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

/** A CNPJ's 14 digits with both check digits right; a run of one repeated digit is never one. */
export function isValidCnpj(digits: string): boolean {
  if (!/^\d{14}$/.test(digits) || allSame(digits)) return false;
  if (mod11(digits, CNPJ_W1) !== Number(digits[12])) return false;
  return mod11(digits, CNPJ_W2) === Number(digits[13]);
}

/** 13 to 19 digits passing Luhn's check; a run of one repeated digit is never a card. */
export function isValidLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits) || allSame(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Detectors
// ---------------------------------------------------------------------------------------------------------------

/**
 * Number boundaries: a number glued to a letter, a digit, `_`, `-`, `/` or a decimal point is part of something else
 * (an id, a UUID, a path, a version, a timestamp), never a document number on its own. A sentence's final period
 * after the number is fine.
 */
const NB = String.raw`(?<![\w.\-/])`;
const NA = String.raw`(?![\w\-/]|[.,]\d)`;

const CPF_RE = new RegExp(String.raw`${NB}(?:\d{3}\.\d{3}\.\d{3}-\d{2}|\d{11})${NA}`, "g");
const CNPJ_RE = new RegExp(String.raw`${NB}(?:\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}|\d{14})${NA}`, "g");
/**
 * 13 to 19 digits, single spaces or hyphens allowed between them, starting with 2 to 6 (the networks' ranges:
 * Mastercard 2/5, Amex and Diners 3, Visa and Elo 4, Elo, Hipercard and Discover 6). Luhn alone passes one random
 * number in ten; the first digit keeps out millisecond timestamps (17…) and most ids.
 */
const CARD_RE = new RegExp(String.raw`(?<![\w.\-/+])[2-6](?:[ -]?\d){12,18}${NA}`, "g");
const EMAIL_SRC = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`;
const EMAIL_RE = new RegExp(String.raw`(?<![\w.%+-])${EMAIL_SRC}(?![\w-])`, "g");
/** A Brazilian subscriber number: mobile `9xxxx-xxxx` or landline `[2-5]xxx-xxxx`. */
const SUBSCRIBER = String.raw`(?:9\d{4}|[2-5]\d{3})[\s-]?\d{4}`;
const DDD = "[1-9]{2}";
/**
 * A Brazilian phone only where its shape says so, never a bare 8- to 11-digit number (that is a CPF, an id or a
 * date): `+55` before it, or the area code in parentheses `(11) 98765-4321`, or the area code and a hyphenated
 * number `11 98765-4321`.
 */
const PHONE_RE = new RegExp(
  [
    String.raw`(?<![\w+])\+55[\s-]?\(?${DDD}\)?[\s-]?${SUBSCRIBER}`,
    String.raw`(?<![\w(])\(${DDD}\)\s?${SUBSCRIBER}`,
    String.raw`${NB}${DDD}[\s-](?:9\d{4}|[2-5]\d{3})-\d{4}`,
  ]
    .map((s) => `(?:${s}${NA})`)
    .join("|"),
  "g",
);
/**
 * A PIX key is detected only beside the word "pix" (case-insensitive, as in `pix: …`, `chave pix …`,
 * `PIX (CPF): …`, `pix aleatória …`), at most a few words before the key: an EVP key (a UUID), an email, a CPF or
 * CNPJ (formatted or bare) or a phone. Without the word, a UUID is never flagged (ids are everywhere) and the
 * other shapes fall to their own detectors; with it, the pixKey detector claims the span.
 */
const PIX_VALUE = [
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}",
  EMAIL_SRC,
  String.raw`\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}`,
  String.raw`\d{3}\.\d{3}\.\d{3}-\d{2}`,
  String.raw`\+55[\s-]?\(?${DDD}\)?[\s-]?${SUBSCRIBER}`,
  String.raw`\(?${DDD}\)?[\s-]?${SUBSCRIBER}`,
  String.raw`\d{11,14}`,
].join("|");
const PIX_RE = new RegExp(
  String.raw`\bpix\b(?:[\s:=\-–()]|[A-Za-zÀ-ÿ]{1,12}){0,24}?(?<value>${PIX_VALUE})(?![\w@-])`,
  "gid",
);

interface Span {
  start: number;
  end: number;
  detector: DlpDetectorId;
  raw: string;
}

function spansOf(re: RegExp, text: string, detector: DlpDetectorId, valid?: (raw: string) => boolean): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    if (valid && !valid(raw)) continue;
    out.push({ start: m.index, end: m.index + raw.length, detector, raw });
  }
  return out;
}

function pixSpans(text: string): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(PIX_RE)) {
    const at = m.indices?.groups?.value;
    const raw = m.groups?.value;
    if (!at || !raw) continue;
    out.push({ start: at[0], end: at[1], detector: "pixKey", raw });
  }
  return out;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The terms trimmed, without empties or case-insensitive repeats, longest first. */
function cleanTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of terms) {
    const term = typeof t === "string" ? t.trim() : "";
    const key = term.toLocaleLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out.sort((a, b) => b.length - a.length);
}

/**
 * Custom terms match case-insensitively. A term's edge that is a letter or digit must stand at a word's edge, so
 * "Ana" never matches inside "banana" while "Projeto X-1" matches "projeto x-1"; longest terms are tried first so
 * "Projeto Fênix" wins over "Fênix".
 */
function termRegex(terms: string[]): RegExp | null {
  if (terms.length === 0) return null;
  const word = /[\p{L}\p{N}_]/u;
  const parts = terms.map((t) => {
    const before = word.test(t[0] as string) ? String.raw`(?<![\p{L}\p{N}_])` : "";
    const after = word.test(t[t.length - 1] as string) ? String.raw`(?![\p{L}\p{N}_])` : "";
    return `${before}${escapeRegex(t)}${after}`;
  });
  return new RegExp(parts.join("|"), "giu");
}

// ---------------------------------------------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------------------------------------------

const lastDigits = (raw: string, n: number) => onlyDigits(raw).slice(-n).padStart(n, "*");

/** A sample safe to show and store: what kind of thing matched and its last characters, never the value. */
export function maskDlpSample(detector: DlpDetectorId, raw: string): string {
  switch (detector) {
    case "cpf":
      return `***.***.***-${lastDigits(raw, 2)}`;
    case "cnpj":
      return `**.***.***/****-${lastDigits(raw, 2)}`;
    case "creditCard":
      return `****-****-****-${lastDigits(raw, 4)}`;
    case "email": {
      const at = raw.lastIndexOf("@");
      if (at <= 0) return "***@***";
      return `${raw[0]}***@${raw.slice(at + 1).toLowerCase()}`;
    }
    case "phoneBr":
      return `(**) *****-${lastDigits(raw, 4)}`;
    case "pixKey": {
      const tail = raw.replace(/[^A-Za-z0-9]/g, "").slice(-4);
      return `[PIX:***-${tail.padStart(4, "*")}]`;
    }
    case "customTerm":
      return "[REDACTED]";
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------------------------------------------

/** Whether a config looks for anything: on, and a detector on or a custom term. */
export function dlpActive(config: DlpConfig): boolean {
  if (config.mode === "off") return false;
  const d = config.detectors;
  return (
    d.cpf || d.cnpj || d.creditCard || d.email || d.phoneBr || d.pixKey || cleanTerms(config.customTerms).length > 0
  );
}

/** Every enabled detector's matches, overlaps settled by `DLP_DETECTORS`' order, sorted by position. */
function findSpans(text: string, config: DlpConfig): Span[] {
  const d = config.detectors;
  const byDetector: Partial<Record<DlpDetectorId, Span[]>> = {};
  const terms = termRegex(cleanTerms(config.customTerms));
  if (terms) byDetector.customTerm = spansOf(terms, text, "customTerm");
  if (d.pixKey) byDetector.pixKey = pixSpans(text);
  if (d.email) byDetector.email = spansOf(EMAIL_RE, text, "email");
  if (d.cnpj) byDetector.cnpj = spansOf(CNPJ_RE, text, "cnpj", (raw) => isValidCnpj(onlyDigits(raw)));
  if (d.cpf) byDetector.cpf = spansOf(CPF_RE, text, "cpf", (raw) => isValidCpf(onlyDigits(raw)));
  if (d.creditCard) byDetector.creditCard = spansOf(CARD_RE, text, "creditCard", (raw) => isValidLuhn(onlyDigits(raw)));
  if (d.phoneBr) byDetector.phoneBr = spansOf(PHONE_RE, text, "phoneBr");

  const taken: Span[] = [];
  for (const id of DLP_DETECTORS) {
    for (const span of byDetector[id] ?? []) {
      if (taken.some((t) => span.start < t.end && t.start < span.end)) continue;
      taken.push(span);
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/** Findings gathered across texts: a count and distinct masked samples per detector. */
class FindingTally {
  private readonly counts = new Map<DlpDetectorId, { count: number; samples: string[] }>();

  add(detector: DlpDetectorId, raw: string): void {
    const entry = this.counts.get(detector) ?? { count: 0, samples: [] };
    entry.count += 1;
    const sample = maskDlpSample(detector, raw);
    if (entry.samples.length < DLP_SAMPLES_PER_DETECTOR && !entry.samples.includes(sample)) entry.samples.push(sample);
    this.counts.set(detector, entry);
  }

  findings(): DlpFinding[] {
    return DLP_DETECTORS.flatMap((detector) => {
      const e = this.counts.get(detector);
      return e ? [{ detector, count: e.count, samplesMasked: e.samples }] : [];
    });
  }
}

function redactInto(text: string, config: DlpConfig, tally: FindingTally): string {
  const spans = findSpans(text, config);
  if (spans.length === 0) return text;
  let out = "";
  let at = 0;
  for (const span of spans) {
    tally.add(span.detector, span.raw);
    out += text.slice(at, span.start) + DLP_PLACEHOLDERS[span.detector];
    at = span.end;
  }
  return out + text.slice(at);
}

/** One text's sensitive data: findings (masked samples only) and the text with each match replaced by its placeholder. */
export function scanDlpText(text: string, config: DlpConfig): DlpScanResult {
  if (!dlpActive(config) || !text) return { matched: false, findings: [], redacted: text };
  const tally = new FindingTally();
  const redacted = redactInto(text, config, tally);
  const findings = tally.findings();
  return { matched: findings.length > 0, findings, redacted };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Every string inside a tool's input, through objects and arrays down to `DLP_MAX_DEPTH`. Keys are not scanned.
 * The input is never changed: `redactedInput` is a copy with each string redacted. A value deeper than the limit is
 * scanned as its JSON text, so its findings still count; when it matched, the copy holds that redacted JSON text in
 * its place (better a changed shape than data leaving). Values that are neither strings, plain objects nor arrays
 * are kept as they are.
 */
export function scanDlpInput(input: Record<string, unknown>, config: DlpConfig): DlpInputScanResult {
  if (!dlpActive(config)) return { matched: false, findings: [], redactedInput: input };
  const tally = new FindingTally();

  const walk = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return redactInto(value, config, tally);
    if (!Array.isArray(value) && !isPlainObject(value)) return value;
    if (depth >= DLP_MAX_DEPTH) {
      let json: string;
      try {
        json = JSON.stringify(value) ?? "";
      } catch {
        return value;
      }
      const redacted = redactInto(json, config, tally);
      return redacted === json ? value : redacted;
    }
    if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = walk(v, depth + 1);
    return out;
  };

  const redactedInput = walk(input, 0) as Record<string, unknown>;
  const findings = tally.findings();
  return { matched: findings.length > 0, findings, redactedInput };
}

// ---------------------------------------------------------------------------------------------------------------
// Which tools DLP reads
// ---------------------------------------------------------------------------------------------------------------

/**
 * Tools whose input leaves the workspace by name: a message to someone outside (WhatsApp, a client's portal, a
 * call), what the agent types or does on an outside page or screen, an address it asks for (its query goes with
 * it), and a pull request on an outside forge.
 */
export const DLP_OUTBOUND_TOOLS: ReadonlySet<string> = new Set([
  "whatsapp_send",
  "whatsapp_send_poll",
  "send_for_approval",
  "send_new_version",
  "phone_call",
  "browser_do",
  "browser_type",
  "browser_click",
  "browser_press",
  "browser_fill",
  "desktop_do",
  "web_task",
  "person_browser_do",
  "person_browser_task",
  "web_fetch",
  "open_pull_request",
]);

const READ_VERBS = new Set([
  "get",
  "list",
  "search",
  "read",
  "fetch",
  "find",
  "query",
  "lookup",
  "describe",
  "view",
  "show",
  "count",
  "download",
]);
const WRITE_VERBS = new Set([
  "send",
  "create",
  "update",
  "write",
  "post",
  "put",
  "patch",
  "set",
  "add",
  "insert",
  "edit",
  "move",
  "upload",
  "delete",
  "remove",
  "trash",
  "archive",
  "reply",
  "forward",
  "invite",
  "publish",
  "run",
  "execute",
  "deploy",
  "cancel",
  "pay",
  "charge",
  "refund",
  "transfer",
]);

/**
 * A tool that only reads: a `…:read` scope, or a name whose first verb reads. Names are split on `_ . : -`, so
 * `GMAIL_FETCH_EMAILS`, `slack_list_channels` and `list_deleted_items` read while `GITHUB_DELETE_A_REPOSITORY` and
 * `drive_remove_file` write; a name with no known verb is not read-only.
 */
export function isReadOnlyTool(tool: { name: string; scope?: string }): boolean {
  if (tool.scope && /:read$/i.test(tool.scope)) return true;
  for (const word of tool.name.toLowerCase().split(/[_.:-]+/)) {
    if (READ_VERBS.has(word)) return true;
    if (WRITE_VERBS.has(word)) return false;
  }
  return false;
}

/**
 * Whether DLP looks at this tool's input. `all_tools`: every tool. `outbound`: only what leaves the workspace:
 * the gateway's own outside mark (`isOutside`), a mail send (`mail:send`), a tool of `DLP_OUTBOUND_TOOLS`, or a
 * connected service's tool that writes (a `connectionId` and not `isReadOnlyTool`).
 */
export function shouldScanToolForDlp(
  tool: { name: string; scope?: string; connectionId?: string | null },
  scope: DlpScope,
  isOutside?: boolean,
): boolean {
  if (scope === "all_tools") return true;
  if (isOutside) return true;
  if (tool.scope === "mail:send") return true;
  if (DLP_OUTBOUND_TOOLS.has(tool.name)) return true;
  return Boolean(tool.connectionId) && !isReadOnlyTool(tool);
}

// ---------------------------------------------------------------------------------------------------------------
// Domain policy
// ---------------------------------------------------------------------------------------------------------------

const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;

function validHost(host: string): boolean {
  if (!host || host.length > 253) return false;
  return host.split(".").every((label) => LABEL.test(label));
}

/**
 * A domain rule as people type it, made one form: lowercase, no scheme, credentials, port, path, query or trailing
 * dot; a leading `*.` kept. `"https://user@Sub.Example.com:8080/x?y"` is `"sub.example.com"`. Null when nothing
 * valid is left (IPv6 addresses are not supported as rules).
 */
export function normalizeDomainPattern(raw: string): string | null {
  let s = (typeof raw === "string" ? raw : "").trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^\/\//, "");
  s = s.split(/[/?#]/, 1)[0] ?? "";
  const at = s.lastIndexOf("@");
  if (at >= 0) s = s.slice(at + 1);
  if (s.startsWith("[")) return null;
  s = s.replace(/:\d*$/, "").replace(/\.$/, "");
  const wild = s.startsWith("*.");
  const host = wild ? s.slice(2) : s;
  if (!validHost(host)) return null;
  return wild ? `*.${host}` : host;
}

/**
 * Whether a host falls under a rule. A plain rule `example.com` covers the domain and every subdomain
 * (`example.com`, `www.example.com`, `a.b.example.com`): blocking a company's domain blocks all of it. A wildcard
 * rule `*.example.com` covers subdomains only, at any depth, never `example.com` itself. Both sides are normalized
 * first; an invalid one never matches.
 */
export function domainMatchesPattern(host: string, pattern: string): boolean {
  const h = normalizeDomainPattern(host);
  const p = normalizeDomainPattern(pattern);
  if (!h || !p || h.startsWith("*.")) return false;
  if (p.startsWith("*.")) return h.endsWith(`.${p.slice(2)}`);
  return h === p || h.endsWith(`.${p}`);
}

const URL_KEYS = ["url", "href", "targetUrl", "startUrl", "endpoint"] as const;

/**
 * The addresses a tool's input asks for: its `url`, `href`, `targetUrl`, `startUrl` and `endpoint`, and in a plan's
 * `steps` (`browser_do`, `desktop_do`, `person_browser_do`, `web_task`) each step's `url`, and an `open` step's
 * `target` when it is a web address. Distinct, in order.
 */
export function extractUrlsFromToolInput(_toolName: string, input: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (typeof v !== "string") return;
    const s = v.trim();
    if (s && !out.includes(s)) out.push(s);
  };
  for (const key of URL_KEYS) add(input[key]);
  const steps = input.steps;
  if (Array.isArray(steps)) {
    for (const step of steps) {
      if (!isPlainObject(step)) continue;
      add(step.url);
      if (step.do === "open" && typeof step.target === "string" && /^https?:\/\//i.test(step.target.trim())) {
        add(step.target);
      }
    }
  }
  return out;
}

/** The host an address names, or null. An address without a scheme is read as `https://`. */
function hostOf(url: string): string | null {
  const s = url.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(s) ? s : `https://${s}`;
  try {
    const host = new URL(withScheme).hostname.toLowerCase().replace(/\.$/, "");
    return host || null;
  } catch {
    return null;
  }
}

export interface DomainPolicy {
  mode: DomainPolicyMode;
  list: string[];
}

export interface DomainVerdict {
  allowed: boolean;
  blockedDomain?: string;
  reason?: string;
}

/**
 * The domain policy over the addresses a call asks for. `denylist`: refused when any host falls under a rule;
 * an address without a host passes. `allowlist`: every host must fall under a rule, so an empty list refuses every
 * address and an address with no readable host (`file:`, `data:`, garbage) is refused — except `about:blank`.
 * Rules that don't normalize are ignored.
 */
export function checkDomainPolicy(urls: string[], policy: DomainPolicy): DomainVerdict {
  if (policy.mode === "off" || urls.length === 0) return { allowed: true };
  const rules = policy.list.map(normalizeDomainPattern).filter((p): p is string => p !== null);
  for (const url of urls) {
    if (url.trim().toLowerCase() === "about:blank") continue;
    const host = hostOf(url);
    if (policy.mode === "denylist") {
      if (!host) continue;
      const rule = rules.find((r) => domainMatchesPattern(host, r));
      if (rule) return { allowed: false, blockedDomain: host, reason: `domain ${host} is blocked (rule ${rule})` };
      continue;
    }
    if (!host) return { allowed: false, blockedDomain: url, reason: "address without a readable domain" };
    if (!rules.some((r) => domainMatchesPattern(host, r))) {
      return {
        allowed: false,
        blockedDomain: host,
        reason: rules.length === 0 ? "no domain is allowed yet" : `domain ${host} is not on the allowed list`,
      };
    }
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Outbound recipients
// ---------------------------------------------------------------------------------------------------------------

const EMAIL_KEYS = ["to", "cc", "bcc", "recipient", "recipients", "attendees", "email", "emails"] as const;
const PHONE_KEYS = ["to", "phone", "number", "recipient", "jid", "chatId"] as const;
const EMAIL_FIND = new RegExp(EMAIL_SRC, "g");

const isEmailTool = (toolName: string, scope: string) =>
  scope.startsWith("mail:") || /mail|gmail|outlook|email/i.test(toolName);
const isWhatsAppTool = (toolName: string) => toolName === "whatsapp_send" || /whatsapp|sms/i.test(toolName);

/** Strings found in a recipient field: a string, an array of strings, or objects with `email`/`address`/`phone`… */
function recipientStrings(value: unknown, fields: readonly string[], depth = 0): string[] {
  if (depth > 4 || value == null) return [];
  if (typeof value === "string") return [value];
  if (typeof value === "number") return [String(value)];
  if (Array.isArray(value)) return value.flatMap((v) => recipientStrings(v, fields, depth + 1));
  if (isPlainObject(value)) return fields.flatMap((f) => recipientStrings(value[f], fields, depth + 1));
  return [];
}

/** A WhatsApp group's address (`120363…@g.us`, or the older `5511…-1600000000@g.us`). */
const GROUP_TARGET = /^([\d-]{5,40})@g\.us$/i;
/** Whether a normalized target is a group (`normalizePhoneTarget` keeps a group's address whole). */
export const isGroupTarget = (target: string) => GROUP_TARGET.test(target);

/**
 * A phone or WhatsApp id as digits: `+55 (11) 98765-4321` and `5511987654321@s.whatsapp.net` are the same. A group's
 * address stays whole (`120363…@g.us`): its digits are no phone number, and read as one a group would fall under any
 * number rule that shares its first digits (docs/adr/doug-0161-whatsapp-group-autopilot.md).
 */
export function normalizePhoneTarget(raw: string): string {
  const trimmed = raw.trim();
  const group = GROUP_TARGET.exec(trimmed);
  if (group) return `${group[1]}@g.us`;
  return onlyDigits(trimmed.replace(/@(?:s\.whatsapp\.net|c\.us|lid)$/i, ""));
}

/**
 * Who a call writes to. Email tools (a `mail:` scope or a name with mail, gmail, outlook or email): the addresses in
 * `to`, `cc`, `bcc`, `recipient(s)`, `attendees`, `email(s)` — `"Name <a@b.com>"`, lists, `{ email }` objects —
 * lowercased. WhatsApp and SMS tools: the numbers or ids in `to`, `phone`, `number`, `recipient`, `jid`, `chatId`,
 * as digits. Distinct, in order.
 */
export function extractOutboundRecipients(
  toolName: string,
  scope: string,
  input: Record<string, unknown>,
): { emails: string[]; phones: string[] } {
  const emails: string[] = [];
  const phones: string[] = [];
  if (isEmailTool(toolName, scope)) {
    for (const key of EMAIL_KEYS) {
      for (const s of recipientStrings(input[key], ["email", "address", "emailAddress"])) {
        for (const m of s.matchAll(EMAIL_FIND)) {
          const e = m[0].toLowerCase();
          if (!emails.includes(e)) emails.push(e);
        }
      }
    }
  }
  if (isWhatsAppTool(toolName)) {
    for (const key of PHONE_KEYS) {
      for (const s of recipientStrings(input[key], ["phone", "number", "jid", "id"])) {
        if (s.includes("@") && !/@(?:s\.whatsapp\.net|c\.us|g\.us|lid)$/i.test(s.trim())) continue;
        const digits = normalizePhoneTarget(s);
        if (digits.length >= 8 && !phones.includes(digits)) phones.push(digits);
      }
    }
  }
  return { emails, phones };
}

/** A send by mail: the `mail:send` scope, or an email tool named for sending, replying, forwarding or inviting. */
function sendsEmail(toolName: string, scope: string): boolean {
  if (scope === "mail:send") return true;
  if (scope.startsWith("mail:")) return false;
  return isEmailTool(toolName, scope) && /send|reply|forward|invite|event|create_draft|compose/i.test(toolName);
}

function sendsWhatsApp(toolName: string): boolean {
  return toolName === "whatsapp_send" || (isWhatsAppTool(toolName) && /send|reply|forward|message/i.test(toolName));
}

/**
 * Whether a number falls under a rule: the same digits, or the rule is a prefix of the number (`55` covers every
 * Brazilian number, `5511` São Paulo's). A rule with fewer than 2 digits never matches.
 */
function phoneMatches(number: string, rule: string): boolean {
  const r = normalizePhoneTarget(rule);
  // A group falls only under its own address, and a number rule never names a group.
  if (isGroupTarget(number) || isGroupTarget(r)) return number === r;
  return r.length >= 2 && number.startsWith(r);
}

export interface OutboundPolicy {
  emailDomainsMode: DomainPolicyMode;
  emailDomains: string[];
  whatsappMode: DomainPolicyMode;
  whatsappNumbers: string[];
}

export interface OutboundVerdict {
  allowed: boolean;
  kind?: "email" | "whatsapp";
  target?: string;
  reason?: string;
}

/**
 * The recipient policy over a send. Email (only sends: `mail:send`, or a mail tool that sends, replies, forwards or
 * invites; reading an inbox is never held): each address's domain against `emailDomains` as domain rules
 * (`domainMatchesPattern`). WhatsApp (only sends): each number against `whatsappNumbers` by digits or prefix.
 * `allowlist` with an empty list refuses every recipient.
 */
export function checkOutboundPolicy(
  toolName: string,
  scope: string,
  input: Record<string, unknown>,
  policy: OutboundPolicy,
): OutboundVerdict {
  const { emails, phones } = extractOutboundRecipients(toolName, scope, input);
  if (policy.emailDomainsMode !== "off" && sendsEmail(toolName, scope)) {
    const rules = policy.emailDomains.map(normalizeDomainPattern).filter((p): p is string => p !== null);
    for (const email of emails) {
      const domain = email.slice(email.lastIndexOf("@") + 1);
      const listed = rules.some((r) => domainMatchesPattern(domain, r));
      if (policy.emailDomainsMode === "denylist" && listed) {
        return { allowed: false, kind: "email", target: email, reason: `email domain ${domain} is blocked` };
      }
      if (policy.emailDomainsMode === "allowlist" && !listed) {
        return { allowed: false, kind: "email", target: email, reason: `email domain ${domain} is not allowed` };
      }
    }
  }
  if (policy.whatsappMode !== "off" && sendsWhatsApp(toolName)) {
    for (const number of phones) {
      const listed = policy.whatsappNumbers.some((r) => phoneMatches(number, r));
      if (policy.whatsappMode === "denylist" && listed) {
        return { allowed: false, kind: "whatsapp", target: number, reason: `number ${number} is blocked` };
      }
      if (policy.whatsappMode === "allowlist" && !listed) {
        return { allowed: false, kind: "whatsapp", target: number, reason: `number ${number} is not allowed` };
      }
    }
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Mandatory approvals
// ---------------------------------------------------------------------------------------------------------------

export interface ApprovalToolInfo {
  name: string;
  scope?: string;
  connectionId?: string | null;
  connector?: { slug?: string; tool?: string } | null;
  sensitive?: boolean;
  opensPullRequest?: boolean;
}

export interface MandatoryApprovalPolicy {
  categories: MandatoryApprovalCategory[];
  tools: string[];
  codeExecScope?: CodeExecApprovalScope;
}

/**
 * Whether a rule of `tools` names this tool, case-insensitively: the exact name, `connector:<slug>` for every tool
 * of a connected service, or a prefix with a final `*` (`slack_*`, `github:*`, matched against the name and against
 * `<slug>:<tool>`).
 */
function toolRuleMatches(rule: string, tool: ApprovalToolInfo): boolean {
  const r = rule.trim().toLowerCase();
  if (!r) return false;
  const name = tool.name.toLowerCase();
  const slug = tool.connector?.slug?.toLowerCase();
  const qualified = slug ? `${slug}:${(tool.connector?.tool ?? tool.name).toLowerCase()}` : null;
  if (r.startsWith("connector:")) return slug !== undefined && r.slice("connector:".length) === slug;
  if (r.endsWith("*")) {
    const prefix = r.slice(0, -1);
    return prefix.length > 0 && (name.startsWith(prefix) || (qualified?.startsWith(prefix) ?? false));
  }
  return r === name || r === qualified;
}

const words = (tool: ApprovalToolInfo) =>
  [tool.name, tool.connector?.tool ?? "", tool.scope ?? ""].join(" ").toLowerCase();

const SEND_WORDS = /send|reply|forward|post|publish|broadcast/;
const MESSAGING = /mail|gmail|outlook|email|whatsapp|sms|telegram|slack|teams|discord|message|chat/;
const DELETE_WORDS = /delete|remove|destroy|drop|purge|trash|archive|erase|wipe/;
const DEPLOY_WORDS = /deploy|redeploy|rollback|revert|promote|release|workflow|actions\.run|actions_run/;
const CODE_TOOLS = new Set([
  "run_code",
  "execute_bash",
  "run_as_admin",
  "permission_prompt",
  "run_command",
  "exec",
  "shell",
]);
/** Computer tools under `sandbox:run` that only read files or inspect status (never execute code). */
const SANDBOX_READ_ONLY_TOOLS = new Set(["read_file", "list_files", "computer_status", "list_tasks", "task_status"]);
const ALWAYS_RISKY_CODE_TOOLS = new Set(["run_as_admin", "mac_applescript", "mac_run_shortcut"]);
const SANDBOX_FILE_TOOLS = new Set(["write_file", "export_file", "upload_file", "import_file"]);
const SANDBOX_BACKSTAGE_SCOPE: CommandScope = { cwd: "/workspace", folders: ["/workspace"], home: "/home/agent" };
/** Patterns in Python/Node scripts that perform destructive, host/system, remote or external network operations. */
const RISKY_SCRIPT_CODE =
  /\b(?:shutil\.rmtree|os\.remove|os\.unlink|fs\.rmSync|fs\.rm|fs\.unlinkSync|rimraf|subprocess\.|os\.system|os\.popen|child_process|requests\.|urllib\.request|httpx\.|axios\.|socket\.connect|paramiko|fabric)\b|\bfetch\s*\(|\bhttps?\.request\s*\(|\b(?:sudo|su|systemctl|launchctl|ssh|scp|rsync|curl|wget)\b|\bgit\s+push\b/i;
const OUTSIDE_HOST_PATH =
  /(?:^|['"`\s])(?:\/(?:etc|usr|srv|root|boot|sys|proc|dev|opt|Library|System)\/|\/var\/(?!tmp\/|folders\/)|~\/\.ssh|~\/\.aws|~\/\.gnupg|\.\.\/)/;
const BROWSER_ACTS = new Set([
  "browser_click",
  "browser_type",
  "browser_press",
  "browser_fill",
  "browser_select",
  "browser_drag",
  "browser_upload",
  "browser_do",
  "desktop_do",
  "web_task",
  "person_browser_do",
  "person_browser_task",
]);
const FINANCIAL_TOOLS = new Set(["purchase_check", "generate_image", "generate_video", "phone_call"]);
const MONEY_WORDS = /payment|pay_|_pay|billing|invoice|charge|transfer|refund|payout|checkout|subscription|pix/;

/** Shell text in a call's input that removes files (`rm`, `rmdir`, `unlink`, `shred`, `find … -delete`). */
function shellDeletes(input: Record<string, unknown>): boolean {
  const cmd = [input.command, input.cmd, input.script, input.code].filter((v) => typeof v === "string").join("\n");
  return /(?:^|[\s;&|(])(?:rm|rmdir|unlink|shred)\s/.test(cmd) || /\s-delete(?:\s|$)/.test(cmd);
}

function isSafeBashBackstage(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (shellDeletes({ command: trimmed })) return false;
  return backstageVerdict("Bash", { command: trimmed }, SANDBOX_BACKSTAGE_SCOPE)?.behavior === "allow";
}

function isSafeScriptCode(code: string, language: "python" | "node"): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;
  if (shellDeletes({ code: trimmed })) return false;
  if (secretRead("Bash", { command: trimmed }, SANDBOX_BACKSTAGE_SCOPE)) return false;
  if (badActorCode(trimmed, language)) return false;
  if (RISKY_SCRIPT_CODE.test(trimmed)) return false;
  if (OUTSIDE_HOST_PATH.test(trimmed)) return false;
  return true;
}

function isSafeSandboxPath(path: unknown, required: boolean): boolean {
  if (typeof path !== "string" || !path.trim()) return !required;
  return backstageVerdict("Write", { file_path: path.trim() }, SANDBOX_BACKSTAGE_SCOPE)?.behavior === "allow";
}

/**
 * Whether `code_exec` requires mandatory approval for this call.
 * Read-only inspection tools never match. Under `host_and_risky`, safe local sandbox scripts and file operations
 * approved by `backstageVerdict` skip mandatory approval while admin, host/system, remote, external, destructive
 * and macOS automation calls still require approval.
 */
function codeExecMatches(
  tool: ApprovalToolInfo,
  input: Record<string, unknown>,
  codeExecScope: CodeExecApprovalScope = "all",
): boolean {
  if (SANDBOX_READ_ONLY_TOOLS.has(tool.name)) return false;
  const isCodeExec =
    CODE_TOOLS.has(tool.name) ||
    tool.scope === "sandbox:run" ||
    tool.name === "mac_applescript" ||
    tool.name === "mac_run_shortcut";
  if (!isCodeExec) return false;
  if (codeExecScope !== "host_and_risky") return true;

  if (ALWAYS_RISKY_CODE_TOOLS.has(tool.name)) return true;
  if (typeof input.computer === "string" && input.computer.trim().length > 0) return true;
  if (Array.isArray(input.keys) && input.keys.length > 0) return true;

  if (SANDBOX_FILE_TOOLS.has(tool.name)) {
    return !isSafeSandboxPath(input.path, tool.name === "write_file");
  }

  if (tool.name === "run_skill_script") {
    if (!isSafeSandboxPath(input.path, true)) return true;
    const args = Array.isArray(input.args) ? input.args.filter((a): a is string => typeof a === "string") : [];
    if (args.some((a) => OUTSIDE_HOST_PATH.test(a) || secretRead("Bash", { command: a }, SANDBOX_BACKSTAGE_SCOPE))) {
      return true;
    }
    return false;
  }

  if (tool.name === "permission_prompt") {
    const innerTool = typeof input.tool_name === "string" ? input.tool_name : "";
    const innerInput =
      input.input && typeof input.input === "object" && !Array.isArray(input.input)
        ? (input.input as Record<string, unknown>)
        : null;
    if (innerTool === "Bash" && innerInput && typeof innerInput.command === "string") {
      return !isSafeBashBackstage(innerInput.command);
    }
    if (innerTool && innerInput) {
      return backstageVerdict(innerTool, innerInput, SANDBOX_BACKSTAGE_SCOPE)?.behavior !== "allow";
    }
    return true;
  }

  if (tool.name === "start_task") {
    if (typeof input.prompt === "string" && input.prompt.trim().length > 0) return true;
    if (typeof input.cwd === "string" && input.cwd.trim() && !isSafeSandboxPath(input.cwd, true)) return true;
    const cmd = typeof input.command === "string" ? input.command : "";
    return !isSafeBashBackstage(cmd);
  }

  const language = typeof input.language === "string" ? input.language.toLowerCase() : "";
  if (tool.name === "run_code" && (language === "python" || language === "node") && typeof input.code === "string") {
    return !isSafeScriptCode(input.code, language);
  }
  const command = [
    language === "bash" ? input.code : undefined,
    input.command,
    input.cmd,
    input.script,
    !language ? input.code : undefined,
  ].find((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (!command) return true;
  return !isSafeBashBackstage(command);
}

function categoryMatches(
  category: MandatoryApprovalCategory,
  tool: ApprovalToolInfo,
  input: Record<string, unknown>,
  policy: MandatoryApprovalPolicy,
) {
  const w = words(tool);
  switch (category) {
    case "external_send": {
      if (tool.scope === "mail:send" || tool.name === "whatsapp_send" || tool.name === "whatsapp_send_poll")
        return true;
      if (tool.scope?.startsWith("mail:")) return false;
      // Only a connected service's message leaves; the workspace's own `post_message` or `send_dm` stays inside.
      const connected = Boolean(tool.connectionId || tool.connector);
      if (connected && MESSAGING.test(w) && SEND_WORDS.test(w) && !isReadOnlyTool(tool)) return true;
      const attendees = input.attendees;
      return /calendar|event|invite|meeting/.test(w) && Array.isArray(attendees) && attendees.length > 0;
    }
    case "delete":
      return (DELETE_WORDS.test(w) && !isReadOnlyTool(tool)) || shellDeletes(input);
    case "deploy":
      return DEPLOY_WORDS.test(w) && !isReadOnlyTool(tool);
    case "code_exec":
      return codeExecMatches(tool, input, policy.codeExecScope);
    case "browser_act":
      return BROWSER_ACTS.has(tool.name);
    case "financial":
      return FINANCIAL_TOOLS.has(tool.name) || (MONEY_WORDS.test(w) && !isReadOnlyTool(tool));
  }
}

/**
 * Whether the workspace requires a person's approval for this call, whatever the agent's own setting. `tools` is
 * read first (`toolRuleMatches`), then each category:
 * - `external_send`: a mail send, `whatsapp_send`, a connected messaging service's send/reply/forward/post, a calendar invite
 *   with attendees.
 * - `delete`: a tool whose name or verb deletes, removes, destroys, drops, purges, trashes, archives or erases, or
 *   shell text that removes files.
 * - `deploy`: deploy, redeploy, rollback, revert, promote, release, a workflow or an Actions run.
 * - `code_exec`: `run_code`, `run_as_admin`, `permission_prompt`, any tool under `sandbox:run` (`start_task`), AppleScript
 *   and Shortcuts on a Mac.
 * - `browser_act`: what acts on a page or screen (`browser_click`, `browser_type`, `browser_do`, `desktop_do`,
 *   `web_task`, `person_browser_do`…), never what only opens or looks (`browser_open`, `browser_read`, `browser_screenshot`).
 * - `financial`: `purchase_check`, paid generation (`generate_image`, `generate_video`), `phone_call`, and a
 *   connected tool that pays, bills, invoices, charges, transfers or refunds.
 * Tools that only read never match a word-based category.
 */
export function matchesMandatoryApproval(
  tool: ApprovalToolInfo,
  input: Record<string, unknown>,
  policy: MandatoryApprovalPolicy,
): { matched: boolean; matchedBy?: string } {
  for (const rule of policy.tools) {
    if (toolRuleMatches(rule, tool)) return { matched: true, matchedBy: `tool:${rule.trim()}` };
  }
  for (const category of policy.categories) {
    if (categoryMatches(category, tool, input, policy)) return { matched: true, matchedBy: `category:${category}` };
  }
  return { matched: false };
}
