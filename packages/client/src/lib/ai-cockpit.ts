import { planState } from "@talos/ui/plan-state";
import type { AiCockpitAgent, MachineAccount } from "../api/types";

export interface SlottedAccount<T extends MachineAccount = MachineAccount> {
  account: T;
  /** `queue`, `isolated`, or `paused`. */
  role: "queue" | "isolated" | "paused";
  /** 1-based queue position (1 = Conta #1 · Titular, 2..N = Reserva #1..#(N-1)); null when unplaced/isolated/paused. */
  queueSlot: number | null;
  /** 1-based reserve index (`queueSlot - 1`), or null if primary / non-queue. */
  reserveIndex: number | null;
}

export interface AccountSlotsPartition<T extends MachineAccount = MachineAccount> {
  queue: SlottedAccount<T>[];
  unplacedQueue: SlottedAccount<T>[];
  isolated: SlottedAccount<T>[];
  paused: SlottedAccount<T>[];
  all: SlottedAccount<T>[];
}

/**
 * Separates connected accounts into explicit numbered queue slots (`Conta #1 · Titular`, `Reserva #1..#N`),
 * `isolated` (manual/dedicated only), and `paused` (`docs/adr/doug-0171-surgical-plan-control.md`).
 */
export function partitionAccountSlots<T extends MachineAccount>(accounts: readonly T[]): AccountSlotsPartition<T> {
  const queuePlaced = accounts
    .filter((a) => (a.accountRole ?? "queue") === "queue" && typeof a.useOrder === "number")
    .sort((a, b) => (a.useOrder ?? 0) - (b.useOrder ?? 0))
    .map(
      (account, idx): SlottedAccount<T> => ({
        account,
        role: "queue",
        queueSlot: idx + 1,
        reserveIndex: idx === 0 ? null : idx,
      }),
    );

  const placedIds = new Set(queuePlaced.map((s) => s.account.id));
  const unplacedQueue = accounts
    .filter((a) => (a.accountRole ?? "queue") === "queue" && !placedIds.has(a.id))
    .map(
      (account): SlottedAccount<T> => ({
        account,
        role: "queue",
        queueSlot: null,
        reserveIndex: null,
      }),
    );

  const isolated = accounts
    .filter((a) => a.accountRole === "isolated")
    .map(
      (account): SlottedAccount<T> => ({
        account,
        role: "isolated",
        queueSlot: null,
        reserveIndex: null,
      }),
    );

  const paused = accounts
    .filter((a) => a.accountRole === "paused")
    .map(
      (account): SlottedAccount<T> => ({
        account,
        role: "paused",
        queueSlot: null,
        reserveIndex: null,
      }),
    );

  return {
    queue: queuePlaced,
    unplacedQueue,
    isolated,
    paused,
    all: [...queuePlaced, ...unplacedQueue, ...isolated, ...paused],
  };
}

export interface EscalationStep<T extends MachineAccount = MachineAccount> {
  account: T;
  queueSlot: number;
  reserveIndex: number | null;
  usedPercent: number | null;
  ceilingPercent: number | null;
  state: "active" | "ceiling" | "limited" | "signed_out";
}

/**
 * Computes the live deterministic escalation chain from placed queue slots, flagging the first slot currently eligible
 * below its DougBot ceiling and provider limit (`docs/adr/doug-0171-surgical-plan-control.md`).
 */
export function escalationLadderSteps<T extends MachineAccount>(
  queue: readonly SlottedAccount<T>[],
  now = Date.now(),
): EscalationStep<T>[] {
  return queue.map((slot) => {
    const a = slot.account;
    const used = a.usage && a.usage.windows.length > 0 ? planState(a.usage, now).used : null;
    const ceiling = typeof a.policy?.maxWindowPercent === "number" ? a.policy.maxWindowPercent : null;
    let state: EscalationStep<T>["state"] = "active";
    if (a.status !== "active") state = "signed_out";
    else if (a.usage?.limited || (used !== null && used >= 100)) state = "limited";
    else if (ceiling !== null && used !== null && used >= ceiling) state = "ceiling";
    else if (used !== null && used >= 90) state = "ceiling";
    return {
      account: a,
      queueSlot: slot.queueSlot ?? 1,
      reserveIndex: slot.reserveIndex,
      usedPercent: used,
      ceilingPercent: ceiling,
      state,
    };
  });
}

/** How much quota percentage remains reserved outside DougBot (`70` ceiling -> `30` reserved). */
export function ceilingReservedPercent(maxWindowPercent: number | null | undefined): number {
  if (typeof maxWindowPercent !== "number" || maxWindowPercent >= 100) return 0;
  return Math.max(0, Math.min(90, 100 - maxWindowPercent));
}

/** Human-readable summary tag for an agent's current reserve chain rule. */
export function chainRuleKindOf(
  agent: Pick<AiCockpitAgent, "brain" | "accountPinned" | "brainChain">,
): "api" | "pinned" | "custom" | "follow_primary" | "account_queue" {
  if (agent.brain === "model") return "api";
  if (agent.brainChain?.mode === "pinned" || agent.accountPinned) return "pinned";
  if (agent.brainChain?.mode === "custom") return "custom";
  if (agent.brainChain?.followPrimary) return "follow_primary";
  return "account_queue";
}
