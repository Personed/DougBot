import type {
  AgentBrain,
  AgentBrainInput,
  BrainKind,
  Credential,
  Edition,
  MachineAccount,
  MachineAccountKind,
  PlanUsage,
} from "@talos/client";
import {
  type AccountChoice,
  accountAbout,
  accountChain,
  accountTitle,
  chainHasRoom,
  type ExistingAi,
  existingAi,
  lendable,
  ownSignInLower,
  signInOf,
} from "@talos/client/lib/ai-accounts";
import { thinksWith } from "@talos/client/lib/brain";
import { type Advanced, advancedDefaults } from "@talos/client/lib/brain-advanced";
import { type ModelRow, modelInput, modelRows } from "@talos/client/lib/brain-picker";
import { agentGrammar } from "@talos/client/lib/grammar";
import { aiChoiceOf, gateRechecks, type PlanChoice, type PlanGate, planOfAccount } from "@talos/client/lib/no-ai";
import { planWord } from "@talos/client/lib/plan-usage";
import { brainPlan } from "@talos/client/lib/plans";
import { AUTO, isAuto, keyLine } from "@talos/client/lib/providers";
import { planState } from "@talos/ui/plan-state";
import type { TFunction } from "i18next";

/*
 * What only the phone's "Conectar uma IA" decides. Pure, so it is unit-tested.
 */

/**
 * "Usar uma chave de API agora" under a plan that can't sign in on the agent's computer yet. On the phone the key's
 * row is a page away, so every wait for the workspace's computer offers it, as do an offline computer, none and one
 * that can't take the plan, all but on a hold, when nothing runs and a key is no way around it.
 */
export const offersKeyNow = (gate: PlanGate, held: boolean) =>
  gate.state === "preparing"
    ? gate.view !== null && !held
    : !held && (gate.state === "offline" || gate.state === "missing" || gate.state === "unsupported");

/** Where the flow is: the first page, the plans, one plan's page, the API key's, or that key's makers. */
export type FlowView =
  | { page: "home" }
  | { page: "plans" }
  | { page: "plan"; choice: PlanChoice }
  | { page: "key" }
  | { page: "makers" };

/** What Back opens: a list's pick goes back to its list, and a sign-in from a row of what the person has to that row. */
export const flowBack = (view: FlowView, fromRow: boolean): FlowView | null => {
  if (view.page === "home") return null;
  if (view.page === "makers") return { page: "key" };
  return view.page === "plan" && !fromRow ? { page: "plans" } : { page: "home" };
};

/** How often a plan's page asks again while it waits (the web's first run asks as often). */
export const PLAN_POLL_MS = 5000;

/**
 * Whether the plan shown waits on something no event may bring (the first run opens no socket): the workspace's
 * computer on its way, the views not in yet, or what passes by itself (`gateRechecks`: a computer offline, the Cloud's
 * installing or updating a program). Ready, missing, locked and the rest of unsupported stay put until the person does
 * something.
 */
export const pollsPlan = (gate: PlanGate, edition: Edition | null) =>
  gate.state === "preparing" || gate.state === "loading" || gateRechecks(gate, edition);

/* The agent's AI on the phone (the web's "Quem pensa", ADR 0059): what its page lists and reads. */

/** The kind of account a plan brain thinks with; null on the API. */
export const accountKindOf = (brain: BrainKind | undefined): MachineAccountKind | null =>
  brain === "claude_code" || brain === "codex" ? brain : null;

/**
 * The accounts the agent's page lists, as the web's picker: its owner's of that kind (a plan thinks only for its
 * owner's agents, ADR 0059 §3), which its owner or an admin picks, and someone else's only while it is this agent's,
 * or every one of that kind for whoever may use other people's plans (`canUseOthersPlans`) where it is `lendable`.
 */
export const agentAccounts = (
  view: Pick<AgentBrain, "accounts" | "account" | "canUsePlans" | "canUseOthersPlans">,
  kind: MachineAccountKind,
  ownerUserId: string | null | undefined,
  agentName = "",
) =>
  view.accounts.filter(
    (a) =>
      a.kind === kind &&
      ((view.canUsePlans ? a.mine : a.ownerId === ownerUserId) ||
        a.id === view.account ||
        (view.canUseOthersPlans === true && a.ownerId !== ownerUserId && lendable(a, agentName))),
  );

/**
 * Where its runs go at a limit (ADR 0041 §6, as the web's "Quem pensa"): `moves`, another account follows its own in
 * the order; `waits`, its own is at its limit and none of the others has room, so it is the agent that waits.
 */
export function agentChain(
  view: Pick<AgentBrain, "accounts" | "account" | "accountPinned" | "scope">,
  agentId: string,
  ownerUserId: string | null | undefined,
) {
  const chain = accountChain(view.accounts, {
    id: agentId,
    ownerId: ownerUserId ?? null,
    account: view.account,
    pinned: view.accountPinned === true,
    ...(view.scope ? { scope: view.scope } : {}),
  });
  const limited = (a: MachineAccount) => (a.usage ? planState(a.usage).state === "limited" : false);
  const own = chain[0];
  return { moves: chain.length > 1, waits: own !== undefined && limited(own) && !chainHasRoom(chain, limited) };
}

/** The plan usage of what it thinks with: its account's, or the computer's own sign-in's where that thinks for it. */
export function thinkingUsage(
  view: Pick<AgentBrain, "accounts" | "account" | "ownSignIn" | "ownUsage">,
  kind: MachineAccountKind,
): PlanUsage | undefined {
  if (view.account === null) return view.ownSignIn ? view.ownUsage[kind] : undefined;
  return view.accounts.find((a) => a.id === view.account)?.usage ?? undefined;
}

/**
 * The other agents an account thinks for now: picking it takes it from them ("Mover para cá"). One made for all of
 * its owner's agents there (`shared`) takes it from nobody: they think with it too ("Também usada por").
 */
export const takenFrom = (account: Pick<MachineAccount, "usedBy" | "shared">, agentName: string) =>
  account.shared === true ? [] : account.usedBy.filter((n) => n !== agentName);

export { type ModelRow, modelInput, modelRows };

/** The model page's lists: one, or on a plan of several makers' models Automático's and one per maker. */
export function modelSections(rows: ModelRow[]): { maker?: string; rows: ModelRow[] }[] {
  const sections: { maker?: string; rows: ModelRow[] }[] = [];
  for (const r of rows) {
    const last = sections.at(-1);
    if (last && last.maker === r.maker) last.rows.push(r);
    else sections.push({ ...(r.maker ? { maker: r.maker } : {}), rows: [r] });
  }
  return sections;
}

/**
 * What picking an account saves on the agent's page (null: the computer's own sign-in), where the account list is the
 * plan choice: the account, and on another plan that plan's default model (its models aren't this one's), Automático
 * staying Automático, as the web's cards do.
 */
export function accountInput(
  view: Pick<AgentBrain, "brain" | "account" | "accounts" | "effectiveModel">,
  a: Pick<MachineAccount, "id" | "kind" | "provider"> | null,
): Pick<AgentBrainInput, "account" | "model"> {
  const kind = accountKindOf(view.brain);
  const next = a ? planOfAccount(a) : kind ? planOfAccount({ kind, provider: null }) : null;
  if (next === aiChoiceOf(view)) return { account: a?.id ?? null };
  return { account: a?.id ?? null, model: isAuto(view.effectiveModel) ? AUTO : null };
}

type ThinkingView = Pick<AgentBrain, "brain" | "effectiveModel" | "options" | "accounts" | "account">;

/** What thinks, in the one sentence every place says it: the model by the plan that pays for it, or the API's model. */
function thinksNow(t: TFunction, view: ThinkingView): string | undefined {
  const model = modelRows(t, view, brainPlan(view)).find((r) => r.checked)?.label;
  const ai = aiChoiceOf(view);
  return ai === "key" || !model ? model : thinksWith(t, ai, model);
}

/**
 * What the agent's page says once an account is saved (`saved`: the view the save returned): the account it now uses
 * (the computer's own sign-in as the account its owner's agents share), or, when the account was another plan's, what
 * thinks now, since its model changed with it (`accountInput`), as the web's cards say it.
 */
export function accountSaved(
  t: TFunction,
  _language: string,
  agentName: string,
  a: Pick<MachineAccount, "label"> | null,
  input: Pick<AgentBrainInput, "model">,
  saved: ThinkingView,
): string {
  const g = agentGrammar(agentName);
  if ("model" in input) return t("agentPage.work.saved.brain", { ...g, brain: thinksNow(t, saved) ?? "" });
  return a
    ? t("agentPage.work.saved.account", { ...g, account: a.label })
    : t("aiAccounts.done.savedAgent", { agent: agentName, label: ownSignInLower(t, saved.brain) });
}

/**
 * An account as the agent's AI lists it (its page and Connect an AI): its name and plan, the line under it, how full
 * its plan is on a line of its own (as the web's rows), its mark.
 */
export const accountRow = (t: TFunction, choice: AccountChoice<MachineAccount>, agentName: string, locale: string) => {
  const usage = choice.login.usage;
  const word = planWord(t, locale, usage ? planState(usage, Date.now()) : null);
  return {
    label: accountTitle(choice.login),
    sub: accountAbout(t, choice, agentName),
    ...(word ? { below: word } : {}),
    mark: choice.login.provider ?? choice.login.kind,
    off: signInOf(choice.login) === "signed_out",
  };
};

/**
 * Connect an AI's first group: what the person already has for the agent (`existingAi`), each row as it reads, the
 * accounts as the agent's page lists them and a workspace key with the budget line under it.
 */
export function existingRows(
  t: TFunction,
  view: Pick<AgentBrain, "accounts" | "account" | "canUseOthersPlans">,
  keys: readonly Credential[],
  agentName: string,
  locale: string,
) {
  return existingAi(view, keys).map((row: ExistingAi) =>
    row.kind === "key"
      ? {
          key: row.key.id,
          row,
          label: row.key.label,
          sub: keyLine(t, row.key),
          below: t("agentPage.work.brain.modelText", agentGrammar(agentName)),
          mark: row.key.provider,
          off: false,
        }
      : { key: row.choice.login.id, row, ...accountRow(t, row.choice, agentName, locale) },
  );
}

/**
 * What "Voltar ao padrão" saves (`advancedDefaults`). On a key a chosen effort goes back to none (`auto`, the
 * provider's default), "Automático" too; on a computer "Automático" keeps picking its own.
 */
export function advancedResetInput(
  view: Pick<AgentBrain, "brain" | "onlyOwner">,
  now: Advanced,
  autoModel: boolean,
): AgentBrainInput {
  const to = advancedDefaults(view.brain, now);
  return {
    contextTokens: to.contextTokens,
    ...(view.brain === "model"
      ? now.effort === null
        ? {}
        : { effort: AUTO }
      : {
          ...(autoModel ? {} : { effort: to.effort }),
          ...(to.speed !== now.speed ? { speed: to.speed } : {}),
          ...(to.onlyOwner !== view.onlyOwner ? { onlyOwner: to.onlyOwner } : {}),
          ...(now.accountPinned ? { accountPinned: false } : {}),
        }),
  };
}
