/**
 * Plain-language action titles for approvals that run on the computer (`run_code`, `run_skill_script`,
 * `run_as_admin`), used both when creating approvals and when reading/summarizing existing DB rows so no surface
 * (cards, Doug/right-hand summaries, rondas, voice, lock screen, or notifications) ever tells a person an agent
 * wants to "run bash/python code".
 */

export const CODE_APPROVAL_TOOLS = new Set(["run_code", "execute_bash", "run_skill_script", "run_as_admin"]);

export type HeldCommandKind = "merge" | "deploy" | "rollback" | "delete" | "publish" | "push" | "github";

const MIN_ACTION_CHARS = 4;
const MAX_ACTION_CHARS = 90;
const MAX_EXPLICIT_ACTION_CHARS = 120;

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const normalizeSpace = (text: string) => text.replace(/\s+/g, " ").trim();

const stripEmphasis = (text: string) =>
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

const capitalize = (text: string) => (text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : "");

const BARE_CODE_TITLES: readonly RegExp[] = [
  // English: "Run bash code", "Run python code with KEY", "Execute a shell script", "Run script x of the skill y"
  /^(?:run|execute)\s+(?:a\s+|an\s+|the\s+)?(?:(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript)\s+)?(?:code|script|scripts|command|commands)(?:\s+(?:of|from)\s+(?:the\s+)?skill\s+\S+|\s+with\s+.+|\s+in\s+(?:bash|python|node(?:\.js)?|shell))?\s*$/i,
  /^(?:run|execute)\s+(?:the\s+)?script\s+.+\s+of\s+(?:the\s+)?skill\s+.+$/i,
  /^(?:run|execute)\s+as\s+administrator(?:\s+on\s+(?:the\s+)?computer)?\s*$/i,
  // Portuguese: "Rodar código bash", "Executar código python com KEY", "Rodar o script x da habilidade y"
  /^(?:rodar|executar)\s+(?:um\s+|uma\s+|o\s+|a\s+)?(?:c[oó]digo|script|scripts|comando|comandos)(?:\s+(?:de\s+|em\s+)?(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript))?(?:\s+da\s+habilidade\s+\S+|\s+com\s+.+|\s+no\s+computador)?\s*$/i,
  /^(?:rodar|executar)\s+(?:o\s+)?script\s+.+\s+da\s+habilidade\s+.+$/i,
  /^(?:rodar|executar)\s+como\s+administrador\s*$/i,
  // Spanish fallback for legacy/translated strings
  /^ejecutar\s+(?:c[oó]digo|el\s+script)(?:\s+(?:de\s+)?(?:bash|python|node(?:\.js)?|shell)|\s+.+\s+de\s+la\s+habilidad\s+.+)?\s*$/i,
];

/** Whether `title` is empty or a bare technical "Run bash code" / "Rodar código python" runner phrase. */
export function isCodeApprovalTitle(title: string | null | undefined): boolean {
  const clean = normalizeSpace(stripEmphasis(title ?? ""))
    .replace(/[.!?]+$/, "")
    .trim();
  if (!clean) return true;
  return BARE_CODE_TITLES.some((re) => re.test(clean));
}

const RUNNER_PREFIXES: readonly RegExp[] = [
  // Portuguese: "Rodar código bash para ...", "Executar o script foo.py da habilidade bar para ..."
  /^(?:para\s+|pra\s+)?(?:rodar|executar)\s+(?:um\s+|uma\s+|o\s+|a\s+)?(?:c[oó]digo|script|comando)(?:\s+(?:de\s+|em\s+)?(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript))?(?:\s+\S+\s+da\s+habilidade\s+\S+|\s+da\s+habilidade\s+\S+)?(?:\s+como\s+administrador)?\s*(?:para|pra|que\s+vai|que|[:—–-])\s+/i,
  /^(?:para\s+|pra\s+)?(?:rodar|executar)\s+como\s+administrador\s*(?:para|pra|que\s+vai|que|[:—–-])\s+/i,
  // English: "Run bash code to ...", "Run script x of the skill y to ...", "Execute python script: ..."
  /^(?:to\s+)?(?:run|execute)\s+(?:a\s+|an\s+|the\s+)?(?:(?:bash|python|node(?:\.js)?|shell|sh|js|javascript|ts|typescript)\s+)?(?:code|script|command)(?:\s+\S+\s+of\s+(?:the\s+)?skill\s+\S+|\s+(?:of|from)\s+(?:the\s+)?skill\s+\S+)?(?:\s+as\s+administrator)?\s*(?:to|in\s+order\s+to|that\s+will|[:—–-])\s+/i,
  /^(?:to\s+)?(?:run|execute)\s+as\s+administrator\s*(?:to|in\s+order\s+to|[:—–-])\s+/i,
];

/**
 * Strips leading runner boilerplate ("Rodar código bash para ...", "Run python script to ...") so only the
 * concrete action remains, and rejects bare code phrases.
 */
export function stripCodeRunnerPrefix(text: string): string {
  let clean = normalizeSpace(stripEmphasis(text));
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

/**
 * Classifies deterministic computer-held command reasons (`heldCommandReason` in `tools/gateway.ts` +
 * `command-policy.ts`) into semantic action kinds.
 */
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

/** Whether `why` is server-generated policy/hold boilerplate rather than an agent's explanation. */
export function isServerApprovalBoilerplate(why: string | null | undefined): boolean {
  const clean = normalizeSpace(why ?? "");
  if (!clean) return true;
  if (/^The workspace(?:'s DLP policy)? (?:requires|asks) a person\b/i.test(clean)) return true;
  if (heldCommandKind(clean) !== null) return true;
  return false;
}

/**
 * Extracts a short, concrete plain-language action from the opening sentence of `why`, ignoring server boilerplate,
 * inline backticks, code-runner prefixes, and bare code phrases.
 */
export function extractActionFromWhy(why: string | null | undefined, maxChars = MAX_ACTION_CHARS): string | null {
  if (isServerApprovalBoilerplate(why)) return null;
  const normalized = normalizeSpace(stripEmphasis(why ?? ""));
  if (!normalized) return null;
  const first = /^(.+?[.!?])(?:\s+|$)/.exec(normalized)?.[1] ?? normalized;
  const cleaned = stripCodeRunnerPrefix(first)
    .replace(/\s*https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < MIN_ACTION_CHARS || isCodeApprovalTitle(cleaned)) return null;
  return clipWords(cleaned, maxChars);
}

const HELD_TITLES: Record<"en" | "pt", Record<HeldCommandKind, string>> = {
  en: {
    merge: "Make a merge",
    deploy: "Make a deploy",
    rollback: "Roll back a deploy",
    delete: "Remove infrastructure",
    publish: "Publish a release",
    push: "Push changes to the repository",
    github: "Update GitHub directly",
  },
  pt: {
    merge: "Fazer um merge",
    deploy: "Fazer um deploy",
    rollback: "Voltar uma versão",
    delete: "Remover infraestrutura",
    publish: "Publicar uma versão",
    push: "Enviar alterações ao repositório",
    github: "Atualizar o GitHub diretamente",
  },
};

const KNOWN_FALLBACK_TITLES = [
  ...Object.values(HELD_TITLES.en),
  ...Object.values(HELD_TITLES.pt),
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

const keysOf = (params: Record<string, unknown> | null | undefined): string[] => {
  if (!params || !Array.isArray(params.keys)) return [];
  return params.keys.filter((k): k is string => typeof k === "string" && k.trim().length > 0).map((k) => k.trim());
};

/**
 * Resolves the person-facing action title for an approval request (either at creation time or when reading/normalizing
 * existing DB rows), guaranteeing code-tool approvals never surface as "Run bash/python/node code".
 */
export function approvalActionTitle(
  input: {
    tool?: string | null;
    title?: string | null;
    why?: string | null;
    params?: Record<string, unknown> | null;
  },
  lang: "en" | "pt" = "en",
): string {
  const existing = normalizeSpace(input.title ?? "");
  const isCodeTool = input.tool ? CODE_APPROVAL_TOOLS.has(input.tool) : false;
  if (!isCodeTool && !isCodeApprovalTitle(existing)) {
    return existing;
  }

  // 1. Explicit `action` param provided by the agent.
  const explicitRaw = str(input.params?.action);
  if (explicitRaw) {
    const explicit = stripCodeRunnerPrefix(explicitRaw);
    if (explicit.length >= MIN_ACTION_CHARS && !isCodeApprovalTitle(explicit)) {
      return clipWords(explicit, MAX_EXPLICIT_ACTION_CHARS);
    }
  }

  // 2. First sentence of the agent's plain-language `why`.
  const fromWhy = extractActionFromWhy(input.why);
  if (fromWhy) return fromWhy;

  // 3. Existing persisted concrete title (not a bare code phrase or generic fallback).
  if (existing && !isDefaultFallbackTitle(existing)) {
    const cleaned = stripCodeRunnerPrefix(existing);
    if (cleaned.length >= MIN_ACTION_CHARS && !isCodeApprovalTitle(cleaned)) {
      return clipWords(cleaned, MAX_EXPLICIT_ACTION_CHARS);
    }
  }

  // 4. Semantic held-command kind (merge, deploy, rollback, delete, publish, push, GitHub API).
  const held = heldCommandKind(input.why);
  if (held) return HELD_TITLES[lang][held];

  // 5. Vault keys used by `run_code`.
  const keys = keysOf(input.params);
  if (keys.length > 0) {
    return lang === "pt" ? `Usar a chave ${keys.join(", ")}` : `Use saved key ${keys.join(", ")}`;
  }

  // 6. Skill name on `run_skill_script`.
  const skill = str(input.params?.skill);
  if (input.tool === "run_skill_script" && skill) {
    return lang === "pt" ? `Usar a habilidade ${skill}` : `Use the ${skill} skill`;
  }

  // 7. Safe non-code fallback.
  if (input.tool === "run_as_admin") {
    return lang === "pt"
      ? "Executar uma ação de administrador no computador"
      : "Perform an administrator action on the computer";
  }
  return lang === "pt" ? "Executar uma ação no computador" : "Perform an action on the computer";
}
