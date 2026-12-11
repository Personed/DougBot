import { GEMINI_ROUTE_PROTOCOL, PLAN_IMAGE_PROTOCOL, PLAN_IMAGE_TIMEOUT_MS } from "@talos/adapters/machine-protocol";
import { and, type Database, eq, isNull, schema, sql } from "@talos/db";
import type { Agent, MediaImageVia } from "./agents";
import { recordPlanUsage, toolOff } from "./brains/claude-code";
import { planRoom } from "./machine-accounts";
import type { MachineCaller } from "./machine-hub";

/**
 * Pictures drawn on a person's own plan (docs/adr/doug-0159-images-from-a-plan.md): a ChatGPT plan through Codex's
 * image tool, or a Gemini plan through the Antigravity CLI's `generate_image`, on a computer where that account is
 * signed in. The runner's `brain.route` with `image` does the drawing with every other tool off; this file picks the
 * seat, asks, and records the plan's usage. No credits are spent: the plan pays, within its own limits.
 */

export type PlanImageKind = Exclude<MediaImageVia, "wallet">;

/** The plan's name in the agent's and people's words. */
export const PLAN_IMAGE_NAMES: Record<PlanImageKind, string> = {
  codex: "ChatGPT (Codex)",
  antigravity: "Gemini (Antigravity)",
};

/** Where one picture can be drawn: that computer, signed in as that account (null: the computer's own sign-in). */
export interface PlanImageSeat {
  machineId: string;
  account: string | null;
}

/**
 * The seats for an agent's picture, in order: its own brain when it thinks on that plan, then the signed-in accounts of
 * that kind of the person whose AI it thinks with (its account's owner, else its owner), in their order of use, that
 * serve it (everyone, or it is theirs), aren't given alone to another agent, and have room left in their window.
 */
export async function planImageSeats(
  db: Database,
  agent: Pick<Agent, "id" | "orgId" | "ownerUserId" | "brain" | "brainAccountId" | "machineId">,
  kind: PlanImageKind,
  now = Date.now(),
): Promise<PlanImageSeat[]> {
  const { machineAccounts, machines, agents } = schema;
  const seats: PlanImageSeat[] = [];
  const own = agent.brainAccountId
    ? (
        await db
          .select({ owner: machineAccounts.createdBy, kind: machineAccounts.kind })
          .from(machineAccounts)
          .where(and(eq(machineAccounts.orgId, agent.orgId), eq(machineAccounts.id, agent.brainAccountId)))
      )[0]
    : undefined;
  // Its own brain on that plan: its account, or (Codex) the computer's own sign-in. A Gemini picture needs an account.
  if (agent.brain === kind && agent.machineId && (agent.brainAccountId || kind === "codex")) {
    seats.push({ machineId: agent.machineId, account: agent.brainAccountId ?? null });
  }
  const person = own?.owner ?? agent.ownerUserId ?? null;
  if (!person) return seats;
  const rows = await db
    .select({
      id: machineAccounts.id,
      machineId: machineAccounts.machineId,
      usage: machineAccounts.usage,
    })
    .from(machineAccounts)
    .innerJoin(
      machines,
      and(
        eq(machines.orgId, machineAccounts.orgId),
        eq(machines.id, machineAccounts.machineId),
        isNull(machines.deletedAt),
      ),
    )
    .where(
      and(
        eq(machineAccounts.orgId, agent.orgId),
        eq(machineAccounts.status, "active"),
        eq(machineAccounts.kind, kind),
        eq(machineAccounts.createdBy, person),
        person === agent.ownerUserId ? undefined : eq(machineAccounts.serves, "everyone"),
        sql`(${machineAccounts.shared} or not exists (select 1 from ${agents} where ${agents.orgId} = ${machineAccounts.orgId} and ${agents.brainAccountId} = ${machineAccounts.id} and ${agents.archivedAt} is null and ${agents.id} <> ${agent.id}))`,
      ),
    )
    .orderBy(sql`${machineAccounts.useOrder} asc nulls last`, machineAccounts.createdAt, machineAccounts.id);
  for (const r of rows) {
    if (planRoom(r.usage as Parameters<typeof planRoom>[0], now) <= 0) continue;
    if (seats.some((s) => s.account === r.id)) continue;
    seats.push({ machineId: r.machineId, account: r.id });
  }
  return seats;
}

export type PlanImageResult =
  | { ok: true; bytes: Uint8Array; contentType: string; model: string; seat: PlanImageSeat }
  | { ok: false; why: string };

/**
 * One picture from the first seat that can draw it. A seat whose computer is away, paused, too old, with that CLI off
 * or busy is passed over; the last refusal says why none drew. The plan's usage is recorded as the agent's.
 */
export async function drawOnPlan(
  deps: { db: Database; machines: MachineCaller | null | undefined },
  agent: Pick<Agent, "id" | "orgId" | "handle" | "ownerUserId" | "brain" | "brainAccountId" | "machineId">,
  kind: PlanImageKind,
  input: { prompt: string; aspect?: string; runId?: string; signal?: AbortSignal },
): Promise<PlanImageResult> {
  const name = PLAN_IMAGE_NAMES[kind];
  const machines = deps.machines;
  if (!machines) return { ok: false, why: "This server has no connected computers." };
  const seats = await planImageSeats(deps.db, agent, kind);
  if (!seats.length) {
    return {
      ok: false,
      why: `No ${name} account is signed in for you on a connected computer. Its owner connects one in Contas de IA.`,
    };
  }
  let why = `The computer with the ${name} account is offline.`;
  for (const seat of seats) {
    if (input.signal?.aborted) return { ok: false, why: "Canceled." };
    const status = await machines.status(seat.machineId).catch(() => null);
    if (!status?.online || status.paused) continue;
    if (status.protocol < PLAN_IMAGE_PROTOCOL || (kind === "antigravity" && status.protocol < GEMINI_ROUTE_PROTOCOL)) {
      why = `The computer ${status.name} needs a runner update to draw pictures on ${name}.`;
      continue;
    }
    if (toolOff(status, kind === "codex" ? "codex" : "antigravity")) {
      why = `${name} is switched off on the computer ${status.name}.`;
      continue;
    }
    try {
      const reply = await machines.call(
        seat.machineId,
        {
          op: "brain.route",
          agent: { id: agent.id, handle: agent.handle },
          kind,
          ...(seat.account ? { account: seat.account } : {}),
          system: "",
          prompt: input.prompt,
          schema: {},
          timeoutMs: PLAN_IMAGE_TIMEOUT_MS,
          image: input.aspect ? { aspect: input.aspect } : {},
        },
        { timeoutMs: PLAN_IMAGE_TIMEOUT_MS + 15_000, ...(input.signal ? { signal: input.signal } : {}) },
      );
      if ("busy" in reply) {
        why = `The ${name} account is busy with another task right now; try again in a moment.`;
        continue;
      }
      if (!reply.image) {
        why = `The computer ${status.name} made no picture.`;
        continue;
      }
      await recordPlanUsage(deps.db, {
        orgId: agent.orgId,
        agentId: agent.id,
        ...(input.runId ? { runId: input.runId } : {}),
        provider: kind,
        machineId: seat.machineId,
        accountId: seat.account,
        model: reply.model.slice(0, 100),
        inputTokens: Math.max(0, Math.round(reply.usage?.input ?? 0)),
        outputTokens: Math.max(0, Math.round(reply.usage?.output ?? 0)),
        cacheReadTokens: Math.max(0, Math.round(reply.usage?.cacheRead ?? 0)),
      }).catch(() => null);
      return {
        ok: true,
        bytes: new Uint8Array(Buffer.from(reply.image.base64, "base64")),
        contentType: reply.image.contentType,
        model: reply.model,
        seat,
      };
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
  }
  return { ok: false, why };
}
