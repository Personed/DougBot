import { and, asc, type Database, eq, inArray, isNull, schema } from "@talos/db";
import { planState, planWindows } from "@talos/ui/plan-state";
import { planTitle } from "./ai-account-match";
import { listsAgentTo } from "./audience";
import { BRAIN_NAMES, isComputerBrain } from "./brains/types";
import { getMembership } from "./organizations";
import { personBehindCall } from "./requester";
import type { ToolDefinition } from "./tools/types";

const { agents, machineAccounts, machines, users } = schema;

/**
 * `inspect_ai`: the AI accounts connected here and what each agent thinks with, read from stored rows with no model
 * call, so the right hand names accounts that exist and never mixes one account's reset with another's (a Claude plan
 * back at 00:20 read as OpenCode Go's 03:00). Nothing secret: no email, no key, no token.
 */
export const INSPECT_AI_TOOL = "inspect_ai";

/** Accounts and agents listed, at most: a workspace may have many. */
const LISTED = 40;

/** "in 2h 10m", "in 5m", "now": how far a reset is, so a time zone never has to be worked out. */
export function untilText(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  const minutes = Math.ceil(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return `in ${[days ? `${days}d` : "", hours ? `${hours}h` : "", rest || (!days && !hours) ? `${rest}m` : ""]
    .filter(Boolean)
    .join(" ")}`;
}

const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5h",
  seven_day: "7d",
  seven_day_opus: "7d Opus",
  seven_day_sonnet: "7d Sonnet",
  monthly: "month",
};

/** One account's usage in a line: its state, each window's use and its own reset, and when it was read. */
export function usageText(usage: schema.MachinePlanUsage | null | undefined, now: number): string {
  if (!usage) return "usage not read yet";
  const s = planState(usage, now);
  const windows = planWindows(usage, now).map((w) => {
    const name = w.label ?? WINDOW_NAMES[w.kind] ?? w.kind;
    const reset =
      w.resetsAt && Date.parse(w.resetsAt) > now ? `, resets ${w.resetsAt} (${untilText(w.resetsAt, now)})` : "";
    return `${name} ${Math.round(w.used)}%${reset}`;
  });
  const state =
    s.state === "limited"
      ? `AT ITS LIMIT${s.until ? ` until ${s.until} (${untilText(s.until, now)})` : ", reset time unknown"}`
      : s.state === "almost"
        ? "almost at its limit"
        : "has room";
  const models = Object.entries(usage.models ?? {})
    .filter(([, m]) => !m.until || Date.parse(m.until) > now)
    .map(([id, m]) => `${id}${m.until ? ` until ${m.until}` : ""}`);
  const read = Date.parse(usage.at);
  const age = Number.isFinite(read) ? `, read ${Math.max(0, Math.round((now - read) / 60_000))} min ago` : "";
  return [
    `${state}${age}`,
    windows.length ? windows.join("; ") : "",
    models.length ? `models at a limit of their own: ${models.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(". ");
}

interface AccountRow {
  id: string;
  kind: string;
  label: string;
  provider: string | null;
  status: string;
  createdBy: string | null;
  accountRole: string;
  useOrder: number | null;
  usage: schema.MachinePlanUsage | null;
  machineId: string;
}

/**
 * Each account's place in its owner's order of use (docs/adr/doug-0171-surgical-plan-control.md), as the apps name
 * it: the first placed one "Conta #1 (titular)", the next ones "Reserva #1…", the rest by their role.
 */
export function slotNames(accounts: readonly AccountRow[]): Map<string, string> {
  const out = new Map<string, string>();
  const owners = new Set(accounts.map((a) => a.createdBy ?? ""));
  for (const owner of owners) {
    const mine = accounts.filter((a) => (a.createdBy ?? "") === owner);
    const placed = mine
      .filter((a) => a.accountRole === "queue" && typeof a.useOrder === "number")
      .sort((a, b) => (a.useOrder ?? 0) - (b.useOrder ?? 0));
    for (const [i, a] of placed.entries()) out.set(a.id, i === 0 ? "Conta #1 (titular)" : `Reserva #${i}`);
    for (const a of mine)
      if (!out.has(a.id))
        out.set(
          a.id,
          a.accountRole === "paused"
            ? "paused (skipped, still signed in)"
            : a.accountRole === "isolated"
              ? "isolated (only the agents set on it)"
              : "in the queue, after the numbered ones",
        );
  }
  return out;
}

/** The report `inspect_ai` returns, as `personId` may see it: only agents they see, the rest a count. */
export async function aiInspection(db: Database, orgId: string, personId: string, now = Date.now()): Promise<string> {
  const membership = await getMembership(db, personId, orgId);
  if (!membership) return "Only a member of this workspace can see its AI.";
  const [accounts, team] = await Promise.all([
    db
      .select({
        id: machineAccounts.id,
        kind: machineAccounts.kind,
        label: machineAccounts.label,
        provider: machineAccounts.provider,
        status: machineAccounts.status,
        createdBy: machineAccounts.createdBy,
        accountRole: machineAccounts.accountRole,
        useOrder: machineAccounts.useOrder,
        usage: machineAccounts.usage,
        machineId: machineAccounts.machineId,
      })
      .from(machineAccounts)
      .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.status, ["active", "signed_out"])))
      .orderBy(asc(machineAccounts.createdBy), asc(machineAccounts.useOrder), asc(machineAccounts.label)),
    db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.archivedAt), isNull(agents.deletedAt)))
      .orderBy(asc(agents.createdAt)),
  ]);
  const ownerIds = [...new Set(accounts.flatMap((a) => (a.createdBy ? [a.createdBy] : [])))];
  const machineIds = [...new Set(accounts.map((a) => a.machineId))];
  const [owners, computers] = await Promise.all([
    ownerIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds)) : [],
    machineIds.length
      ? db.select({ id: machines.id, name: machines.name }).from(machines).where(inArray(machines.id, machineIds))
      : [],
  ]);
  const ownerName = (id: string | null) =>
    id === personId ? "this person" : (owners.find((o) => o.id === id)?.name ?? "nobody");
  const slots = slotNames(accounts);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const seen = team.filter((a) => listsAgentTo(a, personId, membership));
  const agentsOn = (id: string) => seen.filter((a) => a.brainAccountId === id && isComputerBrain(a.brain));

  const accountLines = accounts.slice(0, LISTED).map((a) => {
    const usedBy = agentsOn(a.id).map((x) => `@${x.handle}`);
    return [
      `- "${a.label}": ${planTitle(a)} (${isComputerBrain(a.kind) ? BRAIN_NAMES[a.kind] : a.kind})`,
      `${ownerName(a.createdBy)}'s, ${slots.get(a.id)}`,
      a.status === "signed_out" ? "SIGNED OUT: it needs signing in again" : usageText(a.usage, now),
      `on ${computers.find((m) => m.id === a.machineId)?.name ?? "a computer"}`,
      usedBy.length ? `agents on it: ${usedBy.join(", ")}` : "no agent on it",
    ].join("; ");
  });

  const agentLines = seen.slice(0, LISTED).map((a) => {
    const head = `- @${a.handle} (${a.name})`;
    if (!isComputerBrain(a.brain)) return `${head}: API, model ${a.model}`;
    const account = a.brainAccountId ? byId.get(a.brainAccountId) : undefined;
    const on = account
      ? `"${account.label}" (${planTitle(account)}, ${ownerName(account.createdBy)}'s ${slots.get(account.id)})`
      : "its computer's own sign-in";
    return `${head}: ${BRAIN_NAMES[a.brain]} on ${on}, model ${a.brainModel ?? "the plan's default"}${
      a.brainAccountPinned ? ", only this account" : ""
    }; owner ${ownerName(a.ownerUserId)}`;
  });

  const hidden = team.length - seen.length;
  return [
    [
      "# AI accounts connected",
      accountLines.length ? accountLines.join("\n") : "No AI plan is signed in here (agents think with API keys).",
      accounts.length > LISTED ? `(${accounts.length - LISTED} more.)` : "",
      "Each account's reset is its own: never give one account's time for another's. A run at one plan's limit goes on with its owner's next account in the queue.",
    ],
    [
      "# What each agent thinks with",
      agentLines.length ? agentLines.join("\n") : "No agents.",
      hidden > 0 ? `(${hidden} more agent${hidden > 1 ? "s" : ""} this person can't see.)` : "",
    ],
    [
      'To move agents: propose_settings_change with, for each agent the person named and no other, `ai_account` (an account\'s name as above, or "model" for the API) and `model` together in one change. A plan is given only by its owner, to an agent they own.',
    ],
  ]
    .map((section) => section.filter(Boolean).join("\n"))
    .join("\n\n");
}

/** The right hand's read of the AI here (`aiInspection`), offered with its setup tools. */
export function inspectAiTool(scope: string): ToolDefinition {
  return {
    name: INSPECT_AI_TOOL,
    description:
      "See the AI accounts connected here (each one's plan, owner, place in its owner's queue: Conta #1 or a Reserva, usage now and when each of its windows resets) and what each agent thinks with now (API or plan, account, model). Read it before changing any agent's AI or model, and before saying when a plan comes back: each account's reset is its own. It changes nothing.",
    scope,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute(_input, ctx) {
      const person = await personBehindCall(ctx);
      if (!person) return { content: "Only a person's request can read the workspace's AI.", isError: true };
      return { content: await aiInspection(ctx.db, ctx.orgId, person) };
    },
  };
}
