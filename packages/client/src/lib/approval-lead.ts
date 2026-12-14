import type { Approval } from "../api/types";
import { approvalWords } from "./approval-origin";
import { capitalize } from "./format";

/** A lead longer than this is a paragraph, not a title. */
const LEAD_MAX = 90;
const LEAD_MIN = 12;
const ACTION_MIN = 4;

export const CODE_APPROVAL_TOOLS = new Set(["run_code", "execute_bash", "run_skill_script", "run_as_admin"]);

export type HeldCommandKind = "merge" | "deploy" | "rollback" | "delete" | "publish" | "push" | "github";

const normalizeSpace = (text: string) => text.replace(/\s+/g, " ").trim();

const stripInline = (text: string) =>
  text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1");

const clipWords = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  const base = (space > Math.floor(max / 2) ? cut.slice(0, space) : cut).trimEnd();
  return `${base.replace(/[,:;.\-–—]+$/, "").trimEnd()}…`;
};

const BARE_CODE_TITLES: readonly RegExp[] = [
  /^(?:run|execute)\s+(?:a\s+|an\s+|the\s+)?(?:(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript)\s+)?(?:code|script|scripts|command|commands)(?:\s+(?:of|from)\s+(?:the\s+)?skill\s+\S+|\s+with\s+.+|\s+in\s+(?:bash|python|node(?:\.js)?|shell))?\s*$/i,
  /^(?:run|execute)\s+(?:the\s+)?script\s+.+\s+of\s+(?:the\s+)?skill\s+.+$/i,
  /^(?:run|execute)\s+as\s+administrator(?:\s+on\s+(?:the\s+)?computer)?\s*$/i,
  /^(?:rodar|executar)\s+(?:um\s+|uma\s+|o\s+|a\s+)?(?:c[oó]digo|script|scripts|comando|comandos)(?:\s+(?:de\s+|em\s+)?(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript))?(?:\s+da\s+habilidade\s+\S+|\s+com\s+.+|\s+no\s+computador)?\s*$/i,
  /^(?:rodar|executar)\s+(?:o\s+)?script\s+.+\s+da\s+habilidade\s+.+$/i,
  /^(?:rodar|executar)\s+como\s+administrador\s*$/i,
  /^ejecutar\s+(?:c[oó]digo|el\s+script)(?:\s+(?:de\s+)?(?:bash|python|node(?:\.js)?|shell)|\s+.+\s+de\s+la\s+habilidad\s+.+)?\s*$/i,
];

/** Whether `title` is empty or a bare technical code-runner label ("Run bash code", "Rodar código python"). */
export function isCodeApprovalTitle(title: string | null | undefined): boolean {
  const clean = normalizeSpace(stripInline(title ?? ""))
    .replace(/[.!?]+$/, "")
    .trim();
  if (!clean) return true;
  return BARE_CODE_TITLES.some((re) => re.test(clean));
}

const KNOWN_FALLBACK_TITLES = [
  "Make a merge",
  "Fazer um merge",
  "Make a deploy",
  "Fazer um deploy",
  "Roll back a deploy",
  "Voltar uma versão",
  "Remove infrastructure",
  "Remover infraestrutura",
  "Publish a release",
  "Publicar uma versão",
  "Push changes to the repository",
  "Enviar alterações ao repositório",
  "Update GitHub directly",
  "Atualizar o GitHub diretamente",
  "Perform an action on the computer",
  "Executar uma ação no computador",
  "Perform an administrator action on the computer",
  "Executar uma ação de administrador no computador",
];

const isDefaultFallbackTitle = (title: string | null | undefined): boolean => {
  if (isCodeApprovalTitle(title)) return true;
  const clean = normalizeSpace(title ?? "");
  if (KNOWN_FALLBACK_TITLES.includes(clean)) return true;
  if (/^(?:Use saved key|Usar a chave) .+$/.test(clean)) return true;
  if (/^(?:Use the .+ skill|Usar a habilidade .+)$/.test(clean)) return true;
  return false;
};

const RUNNER_PREFIXES: readonly RegExp[] = [
  /^(?:para\s+|pra\s+)?(?:rodar|executar)\s+(?:um\s+|uma\s+|o\s+|a\s+)?(?:c[oó]digo|script|comando)(?:\s+(?:de\s+|em\s+)?(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript))?(?:\s+\S+\s+da\s+habilidade\s+\S+|\s+da\s+habilidade\s+\S+)?(?:\s+como\s+administrador)?\s*(?:para|pra|que\s+vai|que|[:—–-])\s+/i,
  /^(?:para\s+|pra\s+)?(?:rodar|executar)\s+como\s+administrador\s*(?:para|pra|que\s+vai|que|[:—–-])\s+/i,
  /^(?:to\s+)?(?:run|execute)\s+(?:a\s+|an\s+|the\s+)?(?:(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript)\s+)?(?:code|script|command)(?:\s+\S+\s+of\s+(?:the\s+)?skill\s+\S+|\s+(?:of|from)\s+(?:the\s+)?skill\s+\S+)?(?:\s+as\s+administrator)?\s*(?:to|in\s+order\s+to|that\s+will|[:—–-])\s+/i,
  /^(?:to\s+)?(?:run|execute)\s+as\s+administrator\s*(?:to|in\s+order\s+to|[:—–-])\s+/i,
];

/**
 * Strips leading code-runner prefixes ("Rodar código bash para ...", "Run python script to ...") so only the
 * concrete real-world action remains, and returns empty string for bare code phrases.
 */
export function stripCodeRunnerPrefix(text: string): string {
  let clean = normalizeSpace(stripInline(text));
  for (const re of RUNNER_PREFIXES) {
    if (re.test(clean)) {
      clean = clean.replace(re, "").trim();
      break;
    }
  }
  clean = clean.replace(/[.!?]+$/, "").trim();
  if (!clean || isCodeApprovalTitle(clean)) return "";
  return capitalize(clean);
}

/** Classifies deterministic server-held command boilerplate (`heldCommandReason`) into a semantic action kind. */
export function heldCommandKind(why: string | null | undefined): HeldCommandKind | null {
  const clean = normalizeSpace(why ?? "");
  if (!clean) return null;
  if (/^This is a merge\b/i.test(clean)) return "merge";
  if (/^This is a deploy\b/i.test(clean)) return "deploy";
  if (/^This is a rollout or a rollback\b/i.test(clean)) return "rollback";
  if (/^(?:This removes infrastructure|This deletes the remote branch|This push deletes )/i.test(clean))
    return "delete";
  if (/^This publishes a package, an image or a release\b/i.test(clean)) return "publish";
  if (/^This calls the GitHub API directly\b/i.test(clean)) return "github";
  if (
    /^(?:This is a mirror push|This push updates|This push goes to|This is a force push|This runs git push|git can't tell which branch|git can't tell this repository's default branch)\b/i.test(
      clean,
    )
  ) {
    return "push";
  }
  return null;
}

/** Whether `why` is generated policy/hold boilerplate rather than an agent's own words. */
export function isServerApprovalBoilerplate(why: string | null | undefined): boolean {
  const clean = normalizeSpace(why ?? "");
  if (!clean) return true;
  if (/^The workspace(?:'s DLP policy)? (?:requires|asks) a person\b/i.test(clean)) return true;
  if (heldCommandKind(clean) !== null) return true;
  return false;
}

/**
 * What the action will do, in the agent's own words, as a title: the first sentence of its `why` (the gateway asks
 * for one that says it plainly, `WHY_PROPERTY`), and the rest as the reason. Null when the why doesn't open with a
 * short sentence (an older request, a long first line) or carries code: the screen keeps the tool's title then.
 */
export function approvalLead(a: Pick<Approval, "why">): { title: string; rest: string | null } | null {
  const words = approvalWords(a);
  if (!words || isServerApprovalBoilerplate(words)) return null;
  const first = /^(.+?[.!?])(?:\s+|$)/.exec(words)?.[1] ?? words;
  const raw = first.replace(/[.!?]+$/, "").trim();
  if (raw.length > LEAD_MAX || /[`{}<>]|https?:/.test(raw)) return null;
  const title = stripCodeRunnerPrefix(raw);
  if (title.length < LEAD_MIN || title.length > LEAD_MAX) return null;
  const rest = words.slice(first.length).trim();
  return { title, rest: rest || null };
}

/**
 * Extracts a plain-language action title for code/command tools (`run_code`, `run_skill_script`, `run_as_admin`),
 * preferring explicit `params.action`, then `why`'s opening sentence (even if longer or lightly formatted), then any
 * non-technical persisted `approval.title`. Returns null if none is usable.
 */
export function codeApprovalAction(
  a: Pick<Approval, "tool" | "title" | "params"> & Partial<Pick<Approval, "why">>,
): string | null {
  const explicitRaw = typeof a.params?.action === "string" ? a.params.action.trim() : "";
  if (explicitRaw) {
    const explicit = stripCodeRunnerPrefix(explicitRaw);
    if (explicit.length >= ACTION_MIN && !isCodeApprovalTitle(explicit)) return clipWords(explicit, LEAD_MAX);
  }
  const lead = approvalLead({ why: a.why ?? null });
  if (lead) return lead.title;
  const words = approvalWords({ why: a.why ?? null });
  if (words && !isServerApprovalBoilerplate(words)) {
    const first = /^(.+?[.!?])(?:\s+|$)/.exec(words)?.[1] ?? words;
    const cleaned = stripCodeRunnerPrefix(first)
      .replace(/\s*https?:\/\/\S+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= ACTION_MIN && !isCodeApprovalTitle(cleaned)) return clipWords(cleaned, LEAD_MAX);
  }
  const existing = normalizeSpace(stripInline(a.title ?? ""));
  if (existing && !isDefaultFallbackTitle(existing)) {
    const cleaned = stripCodeRunnerPrefix(existing);
    if (cleaned.length >= ACTION_MIN && !isCodeApprovalTitle(cleaned)) return clipWords(cleaned, LEAD_MAX);
  }
  return null;
}

/**
 * Returns the remaining explanation under an approval card's title, stripping the opening sentence when it already
 * forms (or matches) `shownTitle` so the UI never prints the exact same sentence twice.
 */
export function approvalLeadRest(
  a: Pick<Approval, "why">,
  shownTitle: string,
  baseText?: string | null,
): string | null {
  const words = normalizeSpace(baseText ?? approvalWords(a) ?? "");
  if (!words) return null;
  const first = /^(.+?[.!?])(?:\s+|$)/.exec(words)?.[1] ?? words;
  const rawFirst = first.replace(/[.!?]+$/, "").trim();
  const strippedFirst = stripCodeRunnerPrefix(first);
  const shownClean = normalizeSpace(shownTitle)
    .replace(/[.!?]+$/, "")
    .trim();
  if (!shownClean) return words;
  const lowerShown = shownClean.toLocaleLowerCase();
  const matches =
    rawFirst.toLocaleLowerCase() === lowerShown ||
    strippedFirst.toLocaleLowerCase() === lowerShown ||
    (shownClean.endsWith("…") &&
      (rawFirst.toLocaleLowerCase().startsWith(shownClean.slice(0, -1).trim().toLocaleLowerCase()) ||
        strippedFirst.toLocaleLowerCase().startsWith(shownClean.slice(0, -1).trim().toLocaleLowerCase())));
  if (!matches) return words;
  const rest = words.slice(first.length).trim();
  return rest || null;
}

/**
 * Normalizes a notification's stored `latest.title` for `approval` rows so legacy notifications that stored
 * "Run bash code" / "Run python code" surface the concrete action from `latest.text` (or null so callers can
 * render their localized fallback) instead of repeating technical code-runner words.
 */
export function cleanNotificationApprovalTitle(
  title: string | null | undefined,
  text: string | null | undefined,
): string | null {
  const cleanTitle = normalizeSpace(title ?? "");
  if (cleanTitle && !isDefaultFallbackTitle(cleanTitle)) return cleanTitle;
  return codeApprovalAction({ tool: "run_code", title: cleanTitle, why: text ?? null, params: {} });
}
