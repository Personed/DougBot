import { expect, test } from "bun:test";
import { DEVIN_PROTOCOL } from "@talos/adapters";
import { DEVIN_CLI_MODELS, sharedSignIn } from "@talos/providers/plans";
import { brainOptions, defaultBrainModel, devinModels, isBrainKind } from "../src/brain-settings";
import { type BrainTurnRequest, type ComputerBrainLink, DevinBrain } from "../src/brains/codex";
import { NO_AI_CODES, UNAVAILABLE_CODES } from "../src/brains/select";
import {
  BRAIN_NAMES,
  BRAIN_PLAN_NAMES,
  type BrainEvent,
  type BrainTurn,
  isComputerBrain,
  isSandboxedBrain,
} from "../src/brains/types";
import { sharesSignIns } from "../src/machine-accounts";

const SESSION = "0193aaaa-0000-7000-8000-00000000d0de";
const ACCOUNT = { id: "0193eeee-0000-7000-8000-0000000000d1", label: "Devin", status: "active" as const };

const turn = (over: Partial<BrainTurn> = {}): BrainTurn => ({
  runId: "0193aaaa-0000-7000-8000-0000000000d1",
  orgId: "org",
  agentId: "agent",
  channelId: "channel",
  threadRootId: null,
  system: "You are Dev.",
  messages: [{ role: "user", content: "run the tests" }],
  tools: [],
  trigger: "run the tests",
  session: { id: SESSION, resume: false, machineId: "m1", cwd: "" },
  account: ACCOUNT,
  ...over,
});

function link(opts: {
  protocol?: number;
  devin?: boolean;
  tools?: { claude: boolean; codex: boolean; devin?: boolean; commands: boolean };
  events?: BrainEvent[];
}): ComputerBrainLink & { sent: BrainTurnRequest[] } {
  const sent: BrainTurnRequest[] = [];
  return {
    sent,
    async status() {
      return {
        online: true,
        execAllowed: true,
        protocol: opts.protocol ?? DEVIN_PROTOCOL,
        executors: opts.devin === false ? {} : { devin: { version: "devin 2026.12.3" } },
        ...(opts.tools ? { access: { tools: opts.tools } } : {}),
      };
    },
    async turn(_machineId, request, { onEvent }) {
      sent.push(request);
      for (const e of opts.events ?? []) onEvent(e);
    },
  };
}

const io = () => ({
  signal: new AbortController().signal,
  executeTool: async () => {
    throw new Error("computer brains don't execute tools in the engine");
  },
});

async function collect(it: AsyncIterable<BrainEvent>) {
  const out: BrainEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const brain = (l: ComputerBrainLink) => new DevinBrain({ link: l, mcp: async () => ({ token: "tok" }) });

test("Devin is a computer brain of its own, never sandboxed, signed in per agent where agents are OS users", () => {
  expect(isBrainKind("devin")).toBe(true);
  expect(isComputerBrain("devin")).toBe(true);
  expect(isSandboxedBrain("devin")).toBe(false);
  expect(BRAIN_NAMES.devin).toBe("Devin CLI");
  expect(BRAIN_PLAN_NAMES.devin).toBe("Devin");
  expect(sharedSignIn("devin")).toBe(false);
  const m = { protocol: DEVIN_PROTOCOL, executors: { mode: "system" } } as never;
  expect(sharesSignIns(m, "devin")).toBe(false);
});

test("a Devin turn goes to the runner as kind devin with its account; its usage passes through as the person's plan", async () => {
  const l = link({
    events: [
      { type: "text_delta", text: "All good." },
      { type: "usage", input: 1000, output: 40, source: "plan", model: "opus" },
      { type: "done", text: "All good.", session: { id: "x" } },
    ],
  });
  const events = await collect(brain(l).run(turn({ model: "opus" }), io()));
  expect(l.sent[0]).toMatchObject({ kind: "devin", account: ACCOUNT.id, model: "opus", session: { id: SESSION } });
  expect(events.at(-1)).toEqual({ type: "done", text: "All good.", session: { id: SESSION } });
});

test("Devin refuses before the runner: an older runner, its CLI missing, its switch off", async () => {
  const first = async (l: ComputerBrainLink) => (await collect(brain(l).run(turn(), io())))[0];
  expect(await first(link({ protocol: DEVIN_PROTOCOL - 1 }))).toMatchObject({ code: "runner_outdated" });
  expect(await first(link({ devin: false }))).toMatchObject({ code: "devin_missing" });
  expect(await first(link({ tools: { claude: true, codex: true, devin: false, commands: true } }))).toMatchObject({
    code: "tool_off",
  });
  expect(UNAVAILABLE_CODES.has("devin_missing")).toBe(true);
  expect(NO_AI_CODES.has("devin_missing")).toBe(true);
});

test("Quem pensa: Devin where its runner and CLI are, its accounts' models (else its families), its CLI's default", () => {
  const machine = {
    id: "m1",
    name: "mac",
    execAllowed: true,
    protocol: DEVIN_PROTOCOL,
    online: true,
    lastSeenAt: new Date(),
    executors: { devin: { version: "devin 2026.12.3", models: [{ id: "swe-1-6-fast", label: "SWE-1.6 Fast" }] } },
  } as never;
  const option = brainOptions(machine).find((o) => o.kind === "devin");
  expect(option).toMatchObject({ available: true, defaultModel: null });
  expect(option?.models.map((m) => m.value)).toEqual(["swe-1-6-fast"]);
  expect(devinModels().map((m) => m.value)).toEqual(DEVIN_CLI_MODELS.map((m) => m.id));
  expect(defaultBrainModel("devin")).toBeNull();
  const old = brainOptions({ ...(machine as object), protocol: DEVIN_PROTOCOL - 1 } as never).find(
    (o) => o.kind === "devin",
  );
  expect(old).toMatchObject({ available: false, reason: "runner_old" });
});
