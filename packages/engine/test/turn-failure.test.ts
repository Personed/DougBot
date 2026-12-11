import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { droppedReply, ProviderError } from "@talos/providers";
import {
  AUTH_REFUSAL_BASE_MS,
  AUTH_REFUSAL_MAX_MS,
  accountFailureKey,
  actingCause,
  apiFailureKey,
  BrainFailure,
  BudgetExceededError,
  CONTINUE_AFTER_WORK_CAUSES,
  chainStandIn,
  classifyTurnFailure,
  clearPlanLimits,
  clearProviderFailure,
  clearProviderFailures,
  enableAccountStandIns,
  isFailoverEligible,
  type MachineStatus,
  noteProviderFailure,
  PersonLimitError,
  PRE_WORK_FAILOVER_CAUSES,
  PROVIDER_FAILURE_HOLD_MS,
  providerFailureHeld,
  setStandInOrder,
  standInAccount,
} from "../src";
import { nextAccountPlan } from "../src/spill";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearProviderFailures();
  const fx = f;
  f = undefined;
  await fx?.close();
});

describe("classifyTurnFailure", () => {
  test("classifies ProviderError across all failure classes", () => {
    expect(classifyTurnFailure(new ProviderError("invalid api key", false, 401))).toBe("authentication");
    expect(classifyTurnFailure(new ProviderError("denied", false, 403))).toBe("authentication");
    expect(classifyTurnFailure(new ProviderError("rate limit exceeded", true, 429))).toBe("rate_limit");
    expect(classifyTurnFailure(new ProviderError("credit balance too low", false, 402))).toBe("billing");
    expect(classifyTurnFailure(new ProviderError("service unavailable", true, 503))).toBe("provider_unavailable");
    expect(classifyTurnFailure(new ProviderError("overloaded", true, 529))).toBe("provider_unavailable");
    expect(classifyTurnFailure(new ProviderError("request timed out", true, 504))).toBe("timeout");
    expect(classifyTurnFailure(new ProviderError("could not reach anthropic", true))).toBe("network");
    expect(classifyTurnFailure(new ProviderError("model not found", false, 404))).toBe("model_not_found");
    expect(classifyTurnFailure(new ProviderError("invalid request body", false, 400))).toBe("invalid_request");
    // Moderation blocks are not provider failures.
    expect(classifyTurnFailure(new ProviderError("flagged by moderation", false, 403))).toBe("other");
  });

  test("never classifies budget or person spending limits as failover causes", () => {
    expect(classifyTurnFailure(new BudgetExceededError("agent-1", 100, 100))).toBe("other");
    expect(classifyTurnFailure(new PersonLimitError("user-1", 100, 100))).toBe("other");
  });

  test("classifies BrainFailure from wire cause, HTTP status, code, and legacy runner message fallback", () => {
    expect(classifyTurnFailure(new BrainFailure("plan_limit", "limit reached", true))).toBe("usage_limit");
    expect(classifyTurnFailure(new BrainFailure("not_logged_in", "sign in again", true))).toBe("authentication");
    expect(classifyTurnFailure(new BrainFailure("timeout", "turn timed out", false))).toBe("timeout");
    expect(classifyTurnFailure(new BrainFailure("brain_stalled", "stalled twice", false))).toBe("timeout");
    expect(classifyTurnFailure(new BrainFailure("empty_reply", "empty", false))).toBe("empty_reply");
    expect(classifyTurnFailure(new BrainFailure("cli_crash", "segfault", false))).toBe("provider_unavailable");

    // Wire cause from protocol >= 50 runners.
    expect(
      classifyTurnFailure(
        new BrainFailure("claude_failed", "oops", true, undefined, false, true, {
          cause: "provider_transient",
          httpStatus: 503,
        }),
      ),
    ).toBe("provider_unavailable");
    expect(
      classifyTurnFailure(
        new BrainFailure("claude_failed", "oops", true, undefined, false, false, { cause: "network" }),
      ),
    ).toBe("network");
    expect(
      classifyTurnFailure(
        new BrainFailure("codex_failed", "oops", true, undefined, false, true, {
          cause: "auth_rejected",
          httpStatus: 401,
        }),
      ),
    ).toBe("authentication");
    expect(
      classifyTurnFailure(
        new BrainFailure("codex_failed", "oops", true, undefined, false, false, { cause: "quota", httpStatus: 429 }),
      ),
    ).toBe("rate_limit");
    expect(
      classifyTurnFailure(
        new BrainFailure("claude_failed", "oops", false, undefined, false, false, {
          cause: "billing",
          httpStatus: 402,
        }),
      ),
    ).toBe("billing");

    // Legacy runners without cause/httpStatus fall back to message inspection.
    expect(classifyTurnFailure(new BrainFailure("codex_failed", "HTTP 502 Bad Gateway", false))).toBe(
      "provider_unavailable",
    );
    expect(classifyTurnFailure(new BrainFailure("codex_failed", "read ECONNRESET", false))).toBe("network");
    expect(classifyTurnFailure(new BrainFailure("opencode_failed", "request timed out after 60s", false))).toBe(
      "timeout",
    );
    expect(classifyTurnFailure(new BrainFailure("codex_failed", "Codex exited with code 1", false))).toBe(
      "provider_unavailable",
    );
    // A model the computer's OpenCode can't run (a free one that was retired): the model isn't found there, before any
    // work, so a backup can answer (docs/adr/doug-0109-cheap-models-lab-path.md).
    expect(
      classifyTurnFailure(
        new BrainFailure("opencode_failed", "OpenCode here doesn't offer opencode/deepseek-v4.1-flash-free: x", false),
      ),
    ).toBe("model_not_found");
    expect(classifyTurnFailure(new BrainFailure("opencode_failed", "OpenCode crashed oddly", false))).toBe("other");

    // Control/computer codes stay "other" so their dedicated handlers own them.
    expect(classifyTurnFailure(new BrainFailure("canceled", "canceled", false))).toBe("other");
    expect(classifyTurnFailure(new BrainFailure("machine_offline", "offline", true))).toBe("other");
    expect(classifyTurnFailure(new BrainFailure("busy", "busy", true))).toBe("other");
    expect(classifyTurnFailure(new BrainFailure("tools_not_locked", "locked", false))).toBe("other");
  });

  test("distinguishes post-work vs pre-work failover eligibility", () => {
    for (const c of CONTINUE_AFTER_WORK_CAUSES) {
      expect(isFailoverEligible(c, true)).toBe(true);
      expect(isFailoverEligible(c, false)).toBe(true);
    }
    expect(PRE_WORK_FAILOVER_CAUSES.has("billing")).toBe(true);
    expect(isFailoverEligible("billing", false)).toBe(true);
    expect(isFailoverEligible("billing", true)).toBe(false);
    expect(isFailoverEligible("model_not_found", false)).toBe(true);
    expect(isFailoverEligible("model_not_found", true)).toBe(false);
    expect(isFailoverEligible("other", false)).toBe(false);
    expect(isFailoverEligible("other", true)).toBe(false);
  });
});

describe("provider failure cooldowns", () => {
  test("holds transient failures for 10 min and clears on success", () => {
    const key = apiFailureKey("org-1", "cred-1", "claude-sonnet-4-5");
    const t0 = 1_000_000;
    const until = noteProviderFailure(key, "provider_unavailable", t0);
    expect(until).toBe(t0 + PROVIDER_FAILURE_HOLD_MS);
    expect(providerFailureHeld(key, t0 + PROVIDER_FAILURE_HOLD_MS - 1)).toEqual({
      until: t0 + PROVIDER_FAILURE_HOLD_MS,
      cause: "provider_unavailable",
    });
    expect(providerFailureHeld(key, t0 + PROVIDER_FAILURE_HOLD_MS)).toBeNull();

    // Clearing on success drops the hold immediately.
    noteProviderFailure(key, "network", t0);
    expect(providerFailureHeld(key, t0 + 1000)).not.toBeNull();
    clearProviderFailure(key);
    expect(providerFailureHeld(key, t0 + 1000)).toBeNull();
  });

  test("backs off authentication refusals exponentially from 5 min up to 60 min and resets on success", () => {
    const key = accountFailureKey("mach-1", "claude_code", "acc-1");
    let t = 10_000_000;
    const expectedHolds = [
      AUTH_REFUSAL_BASE_MS, // 5m
      AUTH_REFUSAL_BASE_MS * 2, // 10m
      AUTH_REFUSAL_BASE_MS * 4, // 20m
      AUTH_REFUSAL_BASE_MS * 8, // 40m
      AUTH_REFUSAL_MAX_MS, // 60m cap
      AUTH_REFUSAL_MAX_MS, // stays at 60m
    ];
    for (const hold of expectedHolds) {
      const until = noteProviderFailure(key, "authentication", t);
      expect(until - t).toBe(hold);
      expect(providerFailureHeld(key, t + hold - 1)?.cause).toBe("authentication");
      // Advance just past expiry so the next auth failure escalates.
      t = until + 1;
      expect(providerFailureHeld(key, t)).toBeNull();
    }

    // Success resets the exponential counter back to 5 min.
    clearProviderFailure(key);
    const resetUntil = noteProviderFailure(key, "authentication", t);
    expect(resetUntil - t).toBe(AUTH_REFUSAL_BASE_MS);
  });

  test("standInAccount, chainStandIn, and nextAccountPlan skip accounts held by provider failure", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub, publicUrl: "https://agentes.chat" };
    const { machineId } = await pairMachine(deps, f.owner.id, f.org.id, {
      name: "Box",
      hostname: "box",
      os: "linux",
      arch: "x64",
      version: "0.8.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/home/agentes/agentes",
      exec: true,
    });
    const [a, b, c] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await f.db.insert(schema.machineAccounts).values([
      {
        id: a,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Claude A",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(1000),
      },
      {
        id: b,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Claude B",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(2000),
      },
      {
        id: c,
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "Codex C",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(3000),
      },
    ]);
    await setStandInOrder(f, f.owner.id, f.org.id, [a, b, c]);
    await f.db
      .update(schema.agents)
      .set({ machineId, brain: "claude_code", brainAccountId: a })
      .where(eq(schema.agents.id, f.agent.id));
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    if (!agent) throw new Error("missing agent");

    const now = Date.now();
    enableAccountStandIns(true);
    // Mark account A as failed -> standInAccount picks B.
    noteProviderFailure(accountFailureKey(machineId, "claude_code", a), "provider_unavailable", now);
    const s1 = await standInAccount(
      f.db,
      f.org.id,
      "claude_code",
      machineId,
      { id: a, label: "Claude A", status: "active" },
      now,
    );
    expect(s1?.id).toBe(b);

    // Mark B as failed too -> chainStandIn skips B and picks cross-brain Codex C.
    noteProviderFailure(accountFailureKey(machineId, "claude_code", b), "timeout", now);
    const chained = await chainStandIn(
      f.db,
      f.org.id,
      "claude_code",
      machineId,
      { id: a, label: "Claude A", status: "active" },
      now,
    );
    expect(chained?.kind).toBe("codex");
    expect(chained?.account.id).toBe(c);

    // nextAccountPlan skips B while held.
    const status: MachineStatus = {
      id: machineId,
      orgId: f.org.id,
      name: "Box",
      online: true,
      execAllowed: true,
      os: "linux",
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: { claude: { version: "1.0.0", loggedIn: true }, detectedAt: new Date().toISOString() },
    };
    const nextHeld = await nextAccountPlan(
      { db: f.db, machines: { status: async () => status } },
      agent,
      {
        kind: "claude_code",
        account: { id: a, label: "Claude A", status: "active" },
        session: { id: "s1", resume: false, machineId, cwd: "" },
      },
      [a],
    );
    expect(nextHeld.plan).toBeNull();

    // Once B's failure is cleared, nextAccountPlan picks B again.
    clearProviderFailure(accountFailureKey(machineId, "claude_code", b));
    const nextReady = await nextAccountPlan(
      { db: f.db, machines: { status: async () => status } },
      agent,
      {
        kind: "claude_code",
        account: { id: a, label: "Claude A", status: "active" },
        session: { id: "s1", resume: false, machineId, cwd: "" },
      },
      [a],
    );
    expect(nextReady.plan?.account?.id).toBe(b);
  });
});

test("a reply that broke off is unavailability for Automático; a model a person chose reads it by its words alone", () => {
  const reset = droppedReply("could not read the model's reply: terminated");
  expect([actingCause(reset, true), actingCause(reset, false)]).toEqual(["provider_unavailable", "other"]);
  // One that already named its cause still does for both: the person's own backups keep taking over.
  const overloaded = droppedReply("provider rejected the request (? overloaded_error): Overloaded", "Overloaded");
  expect([actingCause(overloaded, true), actingCause(overloaded, false)]).toEqual([
    "provider_unavailable",
    "provider_unavailable",
  ]);
});
