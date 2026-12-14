import type { AiLimit, MachineAccount, PlanAccountUsage } from "@talos/client";
import { standInFor } from "@talos/client/lib/ai-panel";
import { formatPercent } from "@talos/client/lib/format";
import { type PlanLevel, planLevel, planState, planWindows } from "@talos/ui/plan-state";
import type { TFunction } from "i18next";

/*
 * What the usage ring's sheet says (the owner's pass of 4 December 2026, docs/adr/doug-0045-simple-mode.md): the
 * tightest account, who stands in for it, and the page's few words in place of the technical ones. Pure, so tested.
 */

const LEVEL_RANK: Record<PlanLevel, number> = { ok: 0, almost: 1, critical: 2, limited: 3 };

/**
 * The account closest to its limit among those signed in with windows known: the plan's own level first (at its
 * limit, past 90%, past 80%), then its fullest window. Null while none has numbers.
 */
export function tightestAccount<A extends Pick<PlanAccountUsage, "signedOut" | "usage">>(
  accounts: readonly A[],
  now = Date.now(),
): A | null {
  let best: { account: A; rank: number; used: number } | null = null;
  for (const account of accounts) {
    if (account.signedOut || !account.usage) continue;
    const first = planWindows(account.usage, now)[0];
    if (!first) continue;
    const used = Math.max(0, Math.min(100, first.used));
    const rank = LEVEL_RANK[planLevel(used, planState(account.usage, now).state === "limited")];
    if (!best || rank > best.rank || (rank === best.rank && used > best.used)) best = { account, rank, used };
  }
  return best?.account ?? null;
}

/**
 * Who answers while the account is at or near its limit: the person's first stand-in on that computer with room left
 * (`standInFor`, ADR doug-0003), and the agents that stopped on it with nothing standing in for them (its AI limit
 * alert). Both empty while the account is fine.
 */
export function coverOf(
  account: Pick<PlanAccountUsage, "accountId" | "machineId" | "usage">,
  accounts: readonly (Pick<MachineAccount, "id" | "label" | "mine" | "status" | "useOrder" | "usage"> & {
    machineId: string;
  })[],
  alerts: readonly Pick<AiLimit, "accountId" | "agents">[],
  now = Date.now(),
): { standIn: string | null; stopped: string[] } {
  const state = account.usage ? planState(account.usage, now).state : "ok";
  const stopped = alerts.filter((a) => a.accountId === account.accountId).flatMap((a) => a.agents.map((x) => x.name));
  if (state === "ok") return { standIn: null, stopped };
  const room = accounts.filter(
    (a) => a.machineId === account.machineId && !(a.usage && planState(a.usage, now).state === "limited"),
  );
  return { standIn: standInFor(room, account.accountId)?.label ?? null, stopped };
}

/**
 * The start of an address, enough to tell two logins apart ("ana.ribeiro…"): its name cut at a dot, dash or underscore
 * by 14 letters, never the whole address on three lines.
 */
export function emailStart(email: string | null | undefined): string | null {
  const local = email?.split("@")[0]?.trim();
  if (!local) return null;
  if (local.length <= 14) return `${local}…`;
  const cut = Math.max(...[".", "_", "-"].map((sep) => local.lastIndexOf(sep, 14)));
  return `${local.slice(0, cut > 2 ? cut : 12)}…`;
}

/**
 * Whose the accounts are and who uses them, said once over the list when it is the same for all ("De Ana · Todos
 * usam"), so no row repeats it. Null when they differ: each row says its own.
 */
export function sharedOwner<A>(accounts: readonly A[], words: (a: A) => string): string | null {
  if (accounts.length < 2) return null;
  const first = words(accounts[0] as A);
  return first && accounts.every((a) => words(a) === first) ? first : null;
}

/**
 * An agent's or a use's part of the account's window in words ("semana 36%"), never its tokens, a word people don't
 * use; "usa agora" where no window splits it; null when there is neither. Its words never part at a line's end.
 */
export function shareFact(t: TFunction, lang: string, window: string | null, row: { share: number; now?: boolean }) {
  return window
    ? `${window} ${formatPercent(lang, row.share)}`.replaceAll(" ", "\u00a0")
    : row.now
      ? t("usageViews.usesNow")
      : null;
}

/** `shareFact` after a name on its line (" · semana 36%"); nothing without one. */
export function shareWords(t: TFunction, lang: string, window: string | null, row: { share: number; now?: boolean }) {
  const fact = shareFact(t, lang, window, row);
  return fact ? ` · ${fact}` : "";
}
