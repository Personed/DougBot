/**
 * Mechanical Vault awareness and `request_secret` guard (ADR 0144):
 *
 * 1. `usableVaultSecretsOf` summarizes which key variable names and login sites are shared with a run,
 *    never returning secret values or untrusted user-written fields (`title`, `description`, `username`;
 *    ADR 0117, ADR 0144 §4).
 * 2. `holdForVaultSecret` runs inside `request_secret`:
 *    - If the exact key or site login is already saved and untried in this run (`vault_uses`), it blocks
 *      opening a duplicate card (`vault.secret_already_saved`).
 *    - If a related key exists under another variable name (or the Vault was not checked yet in this run),
 *      it holds once with the matching server-validated key names (`vault.check_first`).
 *    - Once a saved key or login has been tried in this run (`vault_uses`), replacement cards go through.
 */
import { SECRET_NAME, vaultRule, vaultRuleLabel } from "@talos/adapters";
import { and, type Executor, eq, inArray, or, schema, sql } from "@talos/db";
import { addRunStep } from "../runs";
import { VAULT_LIST_TOOL } from "../tools/scopes";
import type { ToolContext } from "../tools/types";
import { effectiveColumns, runAccess, vaultPersonOfRun } from "./access";
import { forSite } from "./agents";
import { maySeeVault } from "./contact-fill";
import { vaultItemName } from "./refusals";
import type { VaultRun } from "./service";
import { connectionOf, hasValue, hostOf, loadVault } from "./views";

const { agentRunSteps, vaultUses } = schema;

const MAX_CONTEXT_KEYS = 30;
const MAX_CONTEXT_LOGINS = 30;
const MAX_GUARD_SUGGESTIONS = 10;
const MAX_UNCHECKED_KEYS = 20;

export interface UsableVaultKeySummary {
  keyName: string;
}

export interface UsableVaultLoginSummary {
  id: string;
  siteLabel: string;
}

export interface UsableVaultSecrets {
  keys: UsableVaultKeySummary[];
  logins: UsableVaultLoginSummary[];
  totalKeys: number;
  totalLogins: number;
}

export interface SecretAskInput {
  name: string;
  label?: string | null;
  purpose: string;
  origin: string | null;
  username?: string | null;
  codeDigits: number | null;
}

export interface VaultSecretHold {
  code: "vault.secret_already_saved" | "vault.check_first";
  content: string;
}

const STOP_WORDS = new Set([
  "api",
  "key",
  "keys",
  "token",
  "tokens",
  "secret",
  "secrets",
  "auth",
  "password",
  "passwd",
  "pwd",
  "credential",
  "credentials",
  "access",
  "chave",
  "chaves",
  "senha",
  "senhas",
  "acesso",
  "acessos",
  "conta",
  "contas",
  "para",
  "com",
  "prod",
  "dev",
  "env",
  "live",
  "test",
  "app",
  "service",
  "client",
  "private",
  "public",
  "user",
  "account",
  "login",
  "personal",
  "team",
  "default",
  "main",
  "new",
  "old",
  "the",
  "for",
  "and",
  "with",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "em",
  "no",
  "na",
  "os",
  "as",
  "um",
  "uma",
  "por",
  "pra",
  "pro",
  "seu",
  "sua",
]);

const ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["cf", "cloudflare"],
  ["gh", "github"],
  ["gcp", "google"],
  ["aws", "amazon"],
  ["pg", "postgres", "postgresql"],
  ["db", "database"],
  ["mp", "mercadopago"],
  ["wa", "whatsapp"],
  ["tg", "telegram"],
  ["wp", "wordpress"],
  ["openai", "gpt"],
  ["anthropic", "claude"],
];

const ALIAS_MAP = (() => {
  const map = new Map<string, readonly string[]>();
  for (const group of ALIAS_GROUPS) {
    for (const token of group) map.set(token, group);
  }
  return map;
})();

/** Meaningful service tokens from variable names and labels, expanded with bidirectional service aliases. */
function serviceTokens(texts: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const raw of texts) {
    if (!raw) continue;
    const normalized = raw.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (const word of normalized.split(/[^a-z0-9]+/)) {
      if (word.length < 2 || STOP_WORDS.has(word)) continue;
      out.add(word);
      const aliases = ALIAS_MAP.get(word);
      if (aliases) for (const alias of aliases) out.add(alias);
    }
  }
  return out;
}

async function usableItemsForRun(db: Executor, run: VaultRun) {
  const [person, state] = await Promise.all([vaultPersonOfRun(db, run), loadVault(db, run.orgId)]);
  return state.items.filter(
    (item) =>
      !item.missing &&
      (item.kind === "key" || item.kind === "login") &&
      hasValue(item) &&
      runAccess(item.ownerUserId, effectiveColumns(item, connectionOf(state, item)), person, run.agentId) === "use",
  );
}

/**
 * Returns non-secret, non-untrusted Vault keys and login sites usable by this run, for system prompt injection.
 */
export async function usableVaultSecretsOf(db: Executor, run: VaultRun): Promise<UsableVaultSecrets> {
  const empty: UsableVaultSecrets = { keys: [], logins: [], totalKeys: 0, totalLogins: 0 };
  if (!(await maySeeVault({ db, orgId: run.orgId, agentId: run.agentId }))) return empty;
  const items = await usableItemsForRun(db, run);
  const seenKeys = new Set<string>();
  const allKeys: UsableVaultKeySummary[] = [];
  const allLogins: UsableVaultLoginSummary[] = [];
  for (const item of items) {
    if (item.kind === "key") {
      if (!item.keyName || !SECRET_NAME.test(item.keyName) || seenKeys.has(item.keyName)) continue;
      seenKeys.add(item.keyName);
      allKeys.push({ keyName: item.keyName });
    } else if (item.kind === "login" && item.website) {
      const rule = vaultRule(item.website, item.match === "site" ? "site" : "exact");
      if (!rule) continue;
      allLogins.push({ id: item.id, siteLabel: vaultRuleLabel(rule) });
    }
  }
  return {
    keys: allKeys.slice(0, MAX_CONTEXT_KEYS),
    logins: allLogins.slice(0, MAX_CONTEXT_LOGINS),
    totalKeys: allKeys.length,
    totalLogins: allLogins.length,
  };
}

async function triedItemIds(db: Executor, orgId: string, runId: string, itemIds: string[]): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await db
    .select({ itemId: vaultUses.itemId })
    .from(vaultUses)
    .where(
      and(
        eq(vaultUses.orgId, orgId),
        eq(vaultUses.runId, runId),
        inArray(vaultUses.itemId, itemIds),
        inArray(vaultUses.action, ["key", "fill"]),
      ),
    );
  return new Set(rows.map((r) => r.itemId));
}

/**
 * Prevents `request_secret` from re-asking for a credential already saved in the Vault for this run until
 * the agent has actually tried using it (`vault_uses`).
 */
export async function holdForVaultSecret(
  db: Executor,
  ctx: ToolContext,
  ask: SecretAskInput,
): Promise<VaultSecretHold | null> {
  if (ask.codeDigits !== null || !ctx.runId) return null;
  if (!(await maySeeVault(ctx))) return null;
  const run: VaultRun = { orgId: ctx.orgId, agentId: ctx.agentId, runId: ctx.runId };
  const usable = await usableItemsForRun(db, run);

  if (ask.origin !== null) {
    const origin = ask.origin;
    const host = hostOf(origin);
    const siteLogins = usable.filter((item) => item.kind === "login" && forSite(item, origin));
    const wantedUser = ask.username?.trim().toLowerCase() ?? "";
    const candidates = wantedUser
      ? siteLogins.filter((item) => !item.username || item.username.trim().toLowerCase() === wantedUser)
      : siteLogins;
    if (candidates.length === 0) return null;
    const tried = await triedItemIds(
      db,
      ctx.orgId,
      ctx.runId,
      candidates.map((i) => i.id),
    );
    const untried = candidates.filter((i) => !tried.has(i.id));
    if (untried.length === 0) return null;
    const listed = untried
      .slice(0, 5)
      .map((item) => vaultItemName(item))
      .join("; ");
    const first = untried[0];
    if (!first) return null;
    return {
      code: "vault.secret_already_saved",
      content: `Blocked: the Vault already has a login for ${host} shared with you (${listed}), and you haven't tried using it in this run. Do NOT ask the person for it again. Call \`vault_list\` (\`kind: "login"\`, \`site: "${host}"\`) if you need its username, then sign in with \`browser_type_secret\` (or a \`type_secret\` step) passing \`login: "${first.id}"\`. Only if signing in with that saved login fails in this run, call \`request_secret\` again to ask for an updated password.`,
    };
  }

  const usableKeys = usable.filter((item) => item.kind === "key" && item.keyName && SECRET_NAME.test(item.keyName));
  if (usableKeys.length === 0) return null;

  const exactMatches = usableKeys.filter((item) => item.keyName === ask.name);
  if (exactMatches.length > 0) {
    const tried = await triedItemIds(
      db,
      ctx.orgId,
      ctx.runId,
      exactMatches.map((i) => i.id),
    );
    if (exactMatches.some((i) => !tried.has(i.id))) {
      return {
        code: "vault.secret_already_saved",
        content: `Blocked: the Vault already has the key \`${ask.name}\` shared with you for this request, and you haven't tried using it in this run. Do NOT ask the person for it again. Run your command with \`run_code\` passing \`keys: ["${ask.name}"]\` (it sets \`$${ask.name}\` in that command's environment; your CLI's own shell does not load Vault keys automatically). Only if \`run_code\` with \`keys: ["${ask.name}"]\` fails because the service rejected it (401/403 invalid or expired), call \`request_secret\` again to replace it.`,
      };
    }
    // Exact key was already tried in this run (`vault_uses`): allow replacement request.
    return null;
  }

  const triedAll = await triedItemIds(
    db,
    ctx.orgId,
    ctx.runId,
    usableKeys.map((i) => i.id),
  );
  const untriedKeys = usableKeys.filter((i) => !triedAll.has(i.id));
  if (untriedKeys.length === 0) return null;

  const askTokens = serviceTokens([ask.name, ask.label, ask.purpose]);
  const matchedNames = [
    ...new Set(
      untriedKeys
        .filter((item) => {
          const itemTokens = serviceTokens([item.keyName, item.title, item.description]);
          for (const token of askTokens) if (itemTokens.has(token)) return true;
          return false;
        })
        .flatMap((item) => (item.keyName ? [item.keyName] : [])),
    ),
  ];

  const steps = await db
    .select({ kind: agentRunSteps.kind, data: agentRunSteps.data })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, ctx.orgId),
        eq(agentRunSteps.runId, ctx.runId),
        or(
          and(eq(agentRunSteps.kind, "tool_call"), sql`${agentRunSteps.data}->>'name' = ${VAULT_LIST_TOOL}`),
          and(eq(agentRunSteps.kind, "context"), sql`${agentRunSteps.data}->>'vaultSecretHint' is not null`),
        ),
      ),
    );
  const looked = steps.some((s) => s.kind === "tool_call");
  const hints = steps
    .filter((s) => s.kind === "context")
    .map(
      (s) =>
        (s.data as { vaultSecretHint?: { name?: string; matched?: string[]; unchecked?: boolean } }).vaultSecretHint,
    )
    .filter((h): h is NonNullable<typeof h> => Boolean(h));

  if (matchedNames.length > 0) {
    const alreadyWarned = hints.some(
      (h) => h.name === ask.name && Array.isArray(h.matched) && matchedNames.every((n) => h.matched?.includes(n)),
    );
    if (!alreadyWarned) {
      await addRunStep(db, { id: ctx.runId, orgId: ctx.orgId }, "context", {
        vaultSecretHint: { name: ask.name, matched: matchedNames },
      });
      const shown = matchedNames.slice(0, MAX_GUARD_SUGGESTIONS).join(", ");
      const more =
        matchedNames.length > MAX_GUARD_SUGGESTIONS ? ` (+${matchedNames.length - MAX_GUARD_SUGGESTIONS} more)` : "";
      return {
        code: "vault.check_first",
        content: `Hold on: the Vault already has keys that may match what you need (${shown}${more}), saved under another variable name. Call \`vault_list\` (\`kind: "key"\`) and try the matching key with \`run_code\` (\`keys: [...]\`) instead of asking the person again. If none of them fits this account or service, call \`request_secret\` again.`,
      };
    }
  } else if (!looked && hints.length === 0) {
    await addRunStep(db, { id: ctx.runId, orgId: ctx.orgId }, "context", {
      vaultSecretHint: { name: ask.name, unchecked: true },
    });
    const allNames = [...new Set(untriedKeys.flatMap((i) => (i.keyName ? [i.keyName] : [])))];
    const shown = allNames.slice(0, MAX_UNCHECKED_KEYS).join(", ");
    const more = allNames.length > MAX_UNCHECKED_KEYS ? ` (+${allNames.length - MAX_UNCHECKED_KEYS} more)` : "";
    return {
      code: "vault.check_first",
      content: `Not asked yet: you have saved keys in the Vault (${shown}${more}) and haven't checked \`vault_list\` in this run. Call \`vault_list\` (\`kind: "key"\`) first and reuse an existing key with \`run_code\` (\`keys: [...]\`). If none matches, call \`request_secret\` again.`,
    };
  }

  return null;
}
