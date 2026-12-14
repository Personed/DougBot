import type { PubSub } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import { planState, planWindows } from "@talos/ui/plan-state";
import { ago, zoneOf } from "./context";
import { defaultAccountLabel } from "./machine-accounts";
import { type AgentPlanUsageView, type ApiAgentUsage, agentUsageFor, type PlanAccountUsage } from "./plan-usage";
import { personBehindCall } from "./requester";
import { thinkingAgent } from "./right-hand";
import { describeWhen } from "./schedule";
import { agentTokenTotals, type TokenKinds } from "./team-usage";
import type { ToolDefinition, ToolSource } from "./tools/types";
import { checkUsageCap } from "./usage-caps";
import { grantUsageOverride, IGNORE_LIMIT_TOOL } from "./usage-pause";

export const USAGE_TOOL = "get_my_usage";

/** The apps' English names of a plan's windows (`aiAccounts.usage.window`). */
const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5 hours",
  seven_day: "Week",
  seven_day_opus: "Week · Opus",
  seven_day_sonnet: "Week · Sonnet",
  monthly: "Month",
};

/** `Claude plan "Pessoal" (Max), Ana's`; a computer's own sign-in by its maker. */
function planName(a: PlanAccountUsage) {
  const maker = defaultAccountLabel(a.kind, [], a.provider);
  const plan = a.plan ? ` (${a.plan.charAt(0).toUpperCase()}${a.plan.slice(1)})` : "";
  const whose = a.ownerName ? `, ${a.ownerName}'s` : "";
  return a.label ? `${maker} plan "${a.label}"${plan}${whose}` : `the computer's own ${maker} sign-in${plan}${whose}`;
}

/** The plan it thinks with: its windows as the apps draw them (tightest first, a reset one empty), with its part. */
function planText(a: PlanAccountUsage, agentId: string, zone: string, now: Date) {
  const head = `You think with ${planName(a)}${a.signedOut ? ", signed out on its computer" : ""}.`;
  const usage = a.usage;
  if (!usage || (usage.windows.length === 0 && !usage.limited)) {
    return `${head} Its limits aren't known yet: its computer reports them while you think.`;
  }
  const at = now.getTime();
  const when = (iso: string) => describeWhen(new Date(iso), zone, now);
  const lines = planWindows(usage, at).map((w) => {
    const name = WINDOW_NAMES[w.kind] ?? w.label ?? "Other limit";
    const resets = w.resetsAt && Date.parse(w.resetsAt) > at ? `, resets ${when(w.resetsAt)}` : "";
    // Null: a window of unknown length has no estimate.
    const part = w.used > 0 && w.agents ? (w.agents.find((p) => p.agentId === agentId)?.percent ?? 0) : null;
    return `- ${name}: ${w.used}% used${resets}.${part === null ? "" : ` Your part: about ${part}%.`}`;
  });
  const { state, until } = planState(usage, at);
  return [
    head,
    lines.length > 0
      ? `Its limits, shared by everyone who thinks with it (your part is an estimate), as its computer reported them ${ago(new Date(usage.at), at)}:\n${lines.join("\n")}`
      : "",
    state === "limited"
      ? `At the limit${until ? ` until ${when(until)}` : " now"}.`
      : state === "almost"
        ? "Almost at the limit."
        : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Today's and this month's tokens, counted as the usage caps and `team_usage` count them (`agentTokenTotals`): fresh
 * input and output apart, then the prompt cache, plans and API apart. The Usage tab's figures count only the agent's
 * own work, without the calls that routed or judged it: said, so the two never read as a discrepancy.
 */
function tokensText(t: { day: TokenKinds; month: TokenKinds } | undefined) {
  const n = (x: number) => x.toLocaleString("en-US");
  const line = (name: string, k: TokenKinds) => {
    const fresh = k.input + k.output;
    const api = fresh - k.onPlans;
    const split =
      k.onPlans > 0 && api > 0
        ? ` (${n(k.onPlans)} of it on plans, ${n(api)} through the API)`
        : k.onPlans > 0
          ? " (all on plans)"
          : api > 0
            ? " (all through the API)"
            : "";
    return `- ${name}: ${n(k.input)} fresh input and ${n(k.output)} output, ${n(fresh)} together${split}; besides, ${n(k.cacheRead)} read from the prompt cache and ${n(k.cacheWrite)} written to it.`;
  };
  if (!t) return "Tokens: none recorded this month.";
  return [
    "Tokens (UTC day and month), counted as the usage caps and team_usage count them: every model call made for you, your own and the ones that routed or judged your work. Fresh input plus output is what the caps count; the prompt cache is apart.",
    line("Today", t.day),
    line("This month", t.month),
  ].join("\n");
}

function budgetText(api: ApiAgentUsage, zone: string, now: Date) {
  const resets = describeWhen(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)), zone, now);
  return `API budget this month: ${api.budgetPercent}% used. It resets ${resets}.`;
}

/**
 * `get_my_usage`: the agent's own usage as its page's Uso tab shows it (ADR 0063 §6): the windows of the plan it
 * thinks with and its part of each, its tokens this month, and how much of its API budget it used where it thinks
 * through the API (always on the model brain, on a plan once it spent through the API this month). Never another
 * agent's numbers, an account's email or money, whoever asks: the result stays in the run, whose steps the agent's
 * owner reads without `view_usage`, and the answer may go to a channel where not everyone may see costs.
 */
export function createUsageToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: USAGE_TOOL,
    description:
      "Your own usage: the limits of the AI plan you think with (5 hours, week, month: how much is used, your part and when each resets), your tokens this month, and how much of your API budget you used. Call it whenever someone asks about your limits, usage, quota, tokens or what you cost, instead of guessing or saying you can't check.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute(_input, ctx) {
      const now = new Date();
      const person = await personBehindCall(ctx);
      // What thinks for it in this run: the right hand thinks with the person's own AI when they chose one (§11).
      const [row] = await ctx.db
        .select()
        .from(schema.agents)
        .where(and(eq(schema.agents.orgId, ctx.orgId), eq(schema.agents.id, ctx.agentId)));
      const thinker = row ? await thinkingAgent(ctx.db, row, person) : null;
      const thinks =
        thinker && row && thinker !== row
          ? {
              brain: thinker.brain,
              machineId: thinker.machineId,
              accountId: thinker.brainAccountId,
              ownerId: thinker.ownerUserId,
            }
          : undefined;
      const [{ view, brain, api }, zone, cap, [totals]] = await Promise.all([
        agentUsageFor(ctx.db, null, ctx.orgId, ctx.agentId, now, thinks),
        zoneOf(ctx.db, ctx.orgId, person),
        checkUsageCap(ctx.db, ctx.orgId, { agentId: ctx.agentId, personWaiting: true, now }),
        agentTokenTotals(ctx.db, ctx.orgId, { agentId: ctx.agentId }, now),
      ]);
      const capNotes = cap.states
        .filter((s) => s.unit === "tokens" || s.reached)
        .map((s) => {
          const scopeLabel = s.scope === "workspace" ? "Workspace" : "Your";
          const periodLabel = s.period === "day" ? "daily" : "monthly";
          const resets = describeWhen(new Date(s.resetsAt), zone, now);
          const count =
            s.unit === "tokens"
              ? `${s.used.toLocaleString("en-US")} / ${s.limit.toLocaleString("en-US")} tokens`
              : `${s.percent}% used`;
          return `- ${scopeLabel} ${periodLabel} cap (${cap.stops}): ${count}${s.reached ? " (reached)" : ""}, resets ${resets}.`;
        });
      const onApi = brain === "model";
      const parts = [
        view.current
          ? planText(view.current, ctx.agentId, zone, now)
          : onApi
            ? "You think through the API (a key, not a plan): no plan limits, only your monthly budget."
            : "No plan thinks for you right now.",
        tokensText(totals),
        api && (onApi || view.sources.some((s) => s.type === "api")) ? budgetText(api, zone, now) : "",
        capNotes.length > 0 ? `Usage caps:\n${capNotes.join("\n")}` : "",
        "People see the same on your page's Usage tab and in Settings › AI and usage (in Portuguese, Uso and Configurações › IA e uso). Amounts in US$ are there too, for people allowed to see the workspace's costs, never here.",
      ];
      return { content: parts.filter(Boolean).join("\n\n") };
    },
  };
  /**
   * `ignore_usage_limit`: a person in the chat told the agent to ignore its usage limit, so its long work goes on past
   * the pause line up to the plan's own allowance, for this run and its paused ones (`grantUsageOverride`). Who may
   * is who may press Continuar agora.
   */
  const ignore: ToolDefinition = {
    name: IGNORE_LIMIT_TOOL,
    description:
      "Call it only when a person in this conversation tells you to ignore your usage limit or to keep going past it. Your long work then goes on past the usage pause up to the plan's own limit, and your work paused on usage picks up now.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute(_input, ctx) {
      const person = await personBehindCall(ctx);
      const done = person
        ? await grantUsageOverride({ db: ctx.db, pubsub: deps.pubsub }, person, ctx.orgId, ctx.agentId, ctx.runId)
        : null;
      if (!done?.granted) {
        return {
          content:
            "Not allowed: only who asked for this work, your owner or an admin can tell you to go past the usage limit. Tell the person so.",
          isError: true,
        };
      }
      const paused = done.continued > 0 ? ` ${done.continued} of your paused tasks picked up now.` : "";
      return {
        content: `Done: you go on past the usage pause until the plan's own limit (100%).${paused} Tell the person, then keep working.`,
      };
    },
  };
  return { name: "usage", tools: async () => [tool, ignore] };
}
