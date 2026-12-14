import { describe, expect, test } from "bun:test";
import type { AiAccounts, Credential, OrgPlanUsage, PlanAccountUsage, PlanUsage } from "@talos/client";
import type { TFunction } from "i18next";
import {
  apiBudgetLevel,
  apiSpendSummary,
  buildRailUsageRows,
  paceOf,
  paceTick,
  type RailAiRow,
  RING_GEOM,
  ringLayout,
  ringPrimaryRow,
  ringWindows,
} from "../src/components/lab/rail-usage-model";

const t = ((key: string, o?: Record<string, string>) =>
  o?.computer ? `${key}:${o.computer}` : key) as unknown as TFunction;

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const LATER = "2026-12-01T14:30:00.000Z";
const WEEK_LATER = "2026-12-05T00:00:00.000Z";
const PAST = "2026-12-01T11:00:00.000Z";

const makeUsage = (windows: PlanUsage["windows"], extra: Partial<PlanUsage> = {}): PlanUsage => ({
  source: "turn",
  at: "2026-12-01T11:55:00.000Z",
  windows,
  ...extra,
});

const makePartsUsage = (
  windows: PlanUsage["windows"],
  extra: Partial<PlanAccountUsage["usage"] & object> = {},
): NonNullable<PlanAccountUsage["usage"]> => ({
  source: "turn",
  at: "2026-12-01T11:55:00.000Z",
  windows: windows.map((w) => ({ ...w, agents: [] })),
  ...extra,
});

const makeAccount = (over: Partial<PlanAccountUsage> = {}): PlanAccountUsage => ({
  key: "acct-1",
  accountId: "acct-1",
  machineId: "m1",
  machineName: "MacBook",
  kind: "claude_code",
  provider: "claude_code",
  plan: "team",
  label: "Claude Team",
  email: "ana@acme.com",
  ownerName: "Ana",
  mine: true,
  serves: "everyone",
  signedOut: false,
  usage: makePartsUsage([
    { kind: "five_hour", usedPercent: 30, resetsAt: LATER },
    { kind: "seven_day", usedPercent: 55, resetsAt: WEEK_LATER },
  ]),
  monthTokens: 120_000,
  equivalentUsd: 14.5,
  agents: [],
  ...over,
});

const makeRow = (key: string, logo: string, windows: PlanUsage["windows"], limited = false): RailAiRow => ({
  key,
  logo,
  provider: logo,
  name: key,
  plan: "pro",
  usage: makeUsage(windows, { limited }),
  apiKey: false,
});

describe("rail-usage-model", () => {
  test("buildRailUsageRows merges planUsage, deduplicates personal accounts, and separates API keys", () => {
    const planAccount = makeAccount({
      key: "acct_1",
      accountId: "acct_1",
      kind: "claude_code",
      provider: "claude_code",
      label: "Claude Team",
    });
    const ownUsage = makeUsage([{ kind: "five_hour", usedPercent: 10, resetsAt: LATER }]);
    const ownInPlanUsage = makeAccount({
      key: "m1:codex",
      accountId: null,
      kind: "codex",
      provider: "codex",
      label: null,
      plan: "plus",
      usage: makePartsUsage([{ kind: "five_hour", usedPercent: 10, resetsAt: LATER }]),
    });
    const planUsage: OrgPlanUsage = {
      month: "2026-12",
      money: false,
      accounts: [planAccount, ownInPlanUsage],
      api: [],
    };
    const mine: AiAccounts = {
      computers: [
        {
          machineId: "m1",
          name: "MacBook",
          online: true,
          mine: true,
          canAdd: true,
          keys: true,
          brains: { claude_code: true, codex: true },
          own: {
            codex: { plan: "plus", usage: ownUsage },
          },
        },
      ],
      accounts: [
        {
          id: "acct_1",
          kind: "claude_code",
          label: "Claude Team",
          email: "ana@acme.com",
          plan: "team",
          status: "active",
          ownerId: "u1",
          ownerName: "Ana",
          mine: true,
          usedBy: ["Doug"],
          usage: planAccount.usage,
          provider: null,
          keyHint: null,
          machineId: "m1",
          computer: "MacBook",
        },
        {
          id: "acct_extra",
          kind: "antigravity",
          label: "Antigravity Personal",
          email: "ana@acme.com",
          plan: "pro",
          status: "active",
          ownerId: "u1",
          ownerName: "Ana",
          mine: true,
          usedBy: ["Atlas"],
          usage: makeUsage([{ kind: "other", label: "Claude and GPT models · 5h", usedPercent: 42, resetsAt: LATER }]),
          provider: "antigravity",
          keyHint: null,
          machineId: "m1",
          computer: "MacBook",
        },
      ],
    };
    const credentials: Credential[] = [
      {
        id: "cred-1",
        provider: "deepseek",
        label: "DeepSeek",
        keyHint: "9999",
        createdAt: "2026-12-01T00:00:00.000Z",
        revokedAt: null,
      },
    ];

    const built = buildRailUsageRows({
      t,
      planUsage,
      mine,
      agents: [
        {
          name: "Atlas",
          ownerUserId: "u1",
          brain: { kind: "antigravity", model: "Claude", account: "Antigravity Personal" },
        },
      ],
      meUserId: "u1",
      credentials,
      now: NOW,
    });

    expect(built.ringRows.map((r) => r.key)).toEqual(["acct_1", "m1:codex", "acct_extra"]);
    expect(built.otherRows.map((r) => r.key)).toEqual(["key:cred-1"]);
  });

  test("ringWindows keeps primary five_hour + seven_day ahead of sonnet-only windows, handles model groups and passed resets", () => {
    const claudeThree = makeRow("claude-3", "claude_code", [
      { kind: "five_hour", usedPercent: 10, resetsAt: LATER },
      { kind: "seven_day", usedPercent: 40, resetsAt: WEEK_LATER },
      { kind: "seven_day_sonnet", usedPercent: 95, resetsAt: WEEK_LATER },
    ]);
    expect(ringWindows(claudeThree, NOW).map((w) => w.kind)).toEqual(["seven_day", "five_hour"]);

    const modelGroupOnly = makeRow("ag", "antigravity", [
      { kind: "other", label: "Claude and GPT models · 5h", usedPercent: 80, resetsAt: LATER },
      { kind: "other", label: "Claude and GPT models · 7d", usedPercent: 25, resetsAt: WEEK_LATER },
      { kind: "other", label: "Gemini 2.5 Pro models · 5h", usedPercent: 5, resetsAt: LATER },
    ]);
    expect(ringWindows(modelGroupOnly, NOW).map((w) => w.label)).toEqual([
      "Claude and GPT models · 7d",
      "Claude and GPT models · 5h",
    ]);

    const resetPassed = makeRow("expired", "codex", [
      { kind: "five_hour", usedPercent: 100, resetsAt: PAST },
      { kind: "seven_day", usedPercent: 30, resetsAt: WEEK_LATER },
    ]);
    expect(ringWindows(resetPassed, NOW).map((w) => [w.kind, w.used])).toEqual([
      ["seven_day", 30],
      ["five_hour", 0],
    ]);
  });

  test("ringPrimaryRow surfaces the tightest account within a collapsed maker", () => {
    const roomy = makeRow("claude-roomy", "claude_code", [{ kind: "five_hour", usedPercent: 10, resetsAt: LATER }]);
    const exhausted = makeRow("claude-full", "anthropic", [{ kind: "five_hour", usedPercent: 100, resetsAt: LATER }]);
    expect(ringPrimaryRow({ rows: [roomy, exhausted] }, NOW).key).toBe("claude-full");
  });

  test("ringLayout collapses by maker, then overflows past slots into +N preserving tightest makers", () => {
    const r1 = makeRow("c1", "claude_code", [{ kind: "five_hour", usedPercent: 95, resetsAt: LATER }]); // 5% left
    const r2 = makeRow("c2", "anthropic", [{ kind: "five_hour", usedPercent: 20, resetsAt: LATER }]); // 80% left
    const r3 = makeRow("o1", "codex", [{ kind: "five_hour", usedPercent: 40, resetsAt: LATER }]); // 60% left
    const r4 = makeRow("g1", "antigravity", [
      { kind: "other", label: "Claude and GPT · 5h", usedPercent: 85, resetsAt: LATER },
    ]); // 15% left
    const r5 = makeRow("k1", "kimi", [{ kind: "monthly", usedPercent: 50, resetsAt: WEEK_LATER }]); // 50% left
    const r6 = makeRow("z1", "opencode", [{ kind: "monthly", usedPercent: 10, resetsAt: WEEK_LATER }]); // 90% left

    const collapsed = ringLayout([r1, r2, r3, r4, r5], 4, NOW);
    expect(collapsed.more).toEqual([]);
    expect(collapsed.shown.map((g) => g.rows.map((r) => r.key))).toEqual([["c1", "c2"], ["o1"], ["g1"], ["k1"]]);

    const overflow = ringLayout([r1, r2, r3, r4, r5, r6], 4, NOW);
    expect(overflow.shown.map((g) => g.rows[0]?.key)).toEqual(["c1", "g1", "k1"]);
    expect(overflow.more.map((r) => r.key)).toEqual(["o1", "z1"]);

    const tightSlot = ringLayout([r1, r3, r4], 1, NOW);
    expect(tightSlot.shown).toEqual([]);
    expect(tightSlot.more.map((r) => r.key)).toEqual(["c1", "o1", "g1"]);
  });

  test("paceOf and paceTick compute remaining-time fraction and SVG tick coordinates", () => {
    expect(paceOf({ kind: "five_hour", resetsAt: LATER }, NOW)).toBeCloseTo(50, 5);
    expect(
      paceOf({ kind: "other", label: "Claude and GPT models · 7d", resetsAt: "2026-12-05T00:00:00.000Z" }, NOW),
    ).toBeCloseTo(50, 5);
    expect(paceOf({ kind: "five_hour", resetsAt: PAST }, NOW)).toBeNull();

    const radius = 14;
    const tick = paceTick(radius, 25);
    expect(tick.x1).toBeCloseTo(RING_GEOM.size / 2, 5);
    expect(tick.x2).toBeCloseTo(RING_GEOM.size / 2, 5);
    expect(tick.y1).toBeCloseTo(RING_GEOM.size / 2 + (radius - RING_GEOM.paceTick / 2), 5);
    expect(tick.y2).toBeCloseTo(RING_GEOM.size / 2 + (radius + RING_GEOM.paceTick / 2), 5);
  });

  test("apiSpendSummary hides costs when money is false, includes them when true, and maps budget levels", () => {
    const baseApi = [
      {
        agentId: "a1",
        name: "Atlas",
        model: "Claude",
        tokens: 600_000,
        budgetPercent: 25,
        costUsd: 4.5,
        budgetUsd: 20,
      },
      { agentId: "a2", name: "Nova", model: "GPT", tokens: 500_000, budgetPercent: 92, costUsd: 18.4, budgetUsd: 20 },
    ];
    const hiddenMoney = apiSpendSummary({ month: "2026-12", money: false, accounts: [], api: baseApi });
    expect(hiddenMoney).toEqual({ tokens: 1_100_000, maxBudgetPercent: 92, agentCount: 2 });
    expect(apiBudgetLevel(hiddenMoney)).toBe("critical");

    const withMoney = apiSpendSummary({ month: "2026-12", money: true, accounts: [], api: baseApi });
    expect(withMoney).toEqual({
      tokens: 1_100_000,
      maxBudgetPercent: 92,
      agentCount: 2,
      costUsd: 22.9,
      budgetUsd: 40,
    });
    expect(apiBudgetLevel(null)).toBe("ok");
  });
});
