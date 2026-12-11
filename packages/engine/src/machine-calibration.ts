import {
  CALIBRATE_PROTOCOL,
  CALIBRATION_AREAS,
  CALIBRATION_CAUSES,
  CALIBRATION_STATES,
  type CalibrationArea,
  type CalibrationLimits,
  type CalibrationMode,
  type CalibrationRun,
} from "@talos/adapters";
import { and, type Database, desc, eq, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { type MachineCaller, MachineRequestError } from "./machine-hub";
import { getMachine, MachineOfflineError, type MachineRow } from "./machines";
import { requirePermission } from "./organizations";
import { enqueue, type JobHandler } from "./outbox";
import { untrustedBlock } from "./untrusted";

/**
 * A connected Mac measured from the apps, a level recommended per kind of work, and that level applied to its runner
 * (docs/adr/doug-0076-computer-calibration.md). The runner holds the measuring scripts and runs them (`machine.calibrate`);
 * this keeps each measurement in `machine_calibrations`, follows it with the `machine.calibration` job, reads the
 * scripts' recommendation for the apps and the agents, and sets or puts back the runner's limits.
 */

export const CALIBRATION_LEVELS = ["leve", "equilibrado", "desempenho", "maximo"] as const;
export type CalibrationLevel = (typeof CALIBRATION_LEVELS)[number];
const isLevel = (v: unknown): v is CalibrationLevel => (CALIBRATION_LEVELS as readonly unknown[]).includes(v);

/** The job that follows a measurement until it ends. */
export const MACHINE_CALIBRATION_JOB = "machine.calibration";
/** How often the job asks the computer. */
export const CALIBRATION_POLL_MS = 10_000;
/** Past this a measurement nobody heard the end of is over: the longest length's own limit, and some. */
export const CALIBRATION_GIVE_UP_MS = 25 * 60_000;
/** A measurement older than this is suggested again before a level is applied. */
export const CALIBRATION_STALE_MS = 7 * 24 * 3600_000;

type Row = typeof schema.machineCalibrations.$inferSelect;
type Deps = { db: Database; hub: Pick<MachineCaller, "call" | "status">; now?: () => Date };

// ---------- reading what the computer wrote ----------
// The recommendation comes from the person's computer: every field is checked and cut before it reaches anyone.

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const list = (v: unknown, max = 40): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const str = (v: unknown, max = 400): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const ORIGINS = ["medido", "estimado", "publicado"] as const;
const originOf = (v: unknown) => ORIGINS.find((o) => o === v) ?? null;

export interface CalibrationTask {
  label: string;
  time: string | null;
  range: string | null;
  seconds: number | null;
  origin: (typeof ORIGINS)[number] | null;
  note: string | null;
}

export interface CalibrationLevelView {
  id: CalibrationLevel;
  name: string;
  summary: string | null;
  lines: string[];
  heavyJobs: number | null;
  agents: number | null;
  model: { name: string; memoryGb: number | null; tokensPerSecond: number | null; fitsNow: boolean | null } | null;
  tasks: CalibrationTask[];
}

function levelOf(id: CalibrationLevel, v: unknown): CalibrationLevelView {
  const level = obj(v);
  const config = obj(level.config);
  const model = obj(config.modelo);
  const name = str(model.nome, 120);
  return {
    id,
    name: str(level.nome, 60) ?? id,
    summary: str(level.resumo),
    lines: list(level.linhas, 8)
      .map((l) => str(l, 200))
      .filter((l): l is string => l !== null),
    heavyJobs: num(config.trabalhos_paralelos),
    agents: num(config.agentes_claude),
    model: name
      ? {
          name,
          memoryGb: num(model.memoria_gib),
          tokensPerSecond: num(obj(model.tok_s).valor),
          fitsNow: typeof model.cabe_agora === "boolean" ? model.cabe_agora : null,
        }
      : null,
    tasks: list(level.tarefas, 20).map((t) => {
      const task = obj(t);
      return {
        label: str(task.rotulo, 160) ?? "",
        time: str(task.tempo, 40),
        range: str(task.faixa, 80),
        seconds: num(task.segundos),
        origin: originOf(task.origem),
        note: str(task.nota, 300),
      };
    }),
  };
}

/** The level the scripts recommend for `area`, read from their recommendation. */
export function recommendedLevelOf(recommendation: unknown, area: CalibrationArea): CalibrationLevel | null {
  const level = obj(obj(obj(recommendation).areas)[area]).nivel_recomendado;
  return isLevel(level) ? level : null;
}

/** The runner limits a level asks for, within the bounds the runner takes (1–20 tasks, 1–10 agents). */
export function levelLimits(recommendation: unknown, area: CalibrationArea, level: CalibrationLevel) {
  const config = obj(obj(obj(obj(obj(obj(recommendation).areas)[area]).niveis)[level]).config);
  const tasks = num(config.trabalhos_paralelos);
  const agents = num(config.agentes_claude);
  if (tasks === null || agents === null) return null;
  const clamp = (n: number, max: number) => Math.min(max, Math.max(1, Math.round(n)));
  return { maxConcurrentTasks: clamp(tasks, 20), brainMaxProcesses: clamp(agents, 10) } satisfies CalibrationLimits;
}

/** Why a measurement should be taken again before a level is applied: a week old, or taken on battery. */
export function staleReason(row: Pick<Row, "createdAt" | "recommendation">, now: Date): "old" | "battery" | null {
  const measured = Date.parse(String(obj(obj(row.recommendation).medicao).quando ?? "")) || row.createdAt.getTime();
  if (now.getTime() - measured > CALIBRATION_STALE_MS) return "old";
  return obj(obj(obj(row.recommendation).estado).energia).fonte === "bateria" ? "battery" : null;
}

/** What the apps show of a computer's latest measurement. */
export function calibrationView(row: Row, now: Date) {
  const rec = obj(row.recommendation);
  const area = row.area as CalibrationArea;
  const areaRec = obj(obj(rec.areas)[area]);
  const machine = obj(rec.maquina);
  const energy = obj(obj(rec.estado).energia);
  const done = row.status === "done" && row.recommendation !== null;
  return {
    id: row.id,
    status: row.status as (typeof CALIBRATION_STATES)[number],
    area,
    mode: row.mode as CalibrationMode,
    cause: CALIBRATION_CAUSES.find((c) => c === row.cause) ?? null,
    error: row.error,
    startedAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    measuredAt: done ? (str(obj(rec.medicao).quando, 40) ?? row.finishedAt?.toISOString() ?? null) : null,
    stale: done ? staleReason(row, now) : null,
    recommendedLevel: isLevel(row.recommendedLevel) ? row.recommendedLevel : null,
    appliedLevel: isLevel(row.appliedLevel) ? row.appliedLevel : null,
    appliedAt: row.appliedAt?.toISOString() ?? null,
    canUndo: row.previousLimits !== null,
    areas: CALIBRATION_AREAS.map((id) => ({ id, name: str(obj(obj(rec.areas)[id]).nome, 60) })),
    machine: done
      ? {
          model: str(machine.modelo, 80),
          chip: str(machine.chip, 80),
          memoryGb: num(machine.memoria_gib),
          cpu: str(machine.cpu, 120),
          gpuCores: num(machine.gpu_nucleos),
          macos: str(machine.macos, 40),
        }
      : null,
    energy: done ? { text: str(energy.texto, 120), battery: energy.fonte === "bateria" } : null,
    components: list(rec.componentes, 30).map((c) => {
      const item = obj(c);
      return {
        id: str(item.id, 60) ?? "",
        group: str(item.grupo, 60) ?? "",
        name: str(item.nome, 80) ?? "",
        value: str(item.texto, 40),
        unit: str(item.unidade, 80),
        relative: num(item.relativo),
        note: str(item.frase, 300),
      };
    }),
    findings: list(rec.achados, 12).map((f) => ({
      title: str(obj(f).titulo, 200) ?? "",
      text: str(obj(f).texto, 1200),
    })),
    warnings: list(rec.avisos, 12)
      .map((w) => str(w, 400))
      .filter((w): w is string => w !== null),
    reasons: list(areaRec.motivos, 8)
      .map((m) => str(m, 300))
      .filter((m): m is string => m !== null),
    levels: done ? CALIBRATION_LEVELS.map((id) => levelOf(id, obj(areaRec.niveis)[id])) : [],
  };
}
export type CalibrationView = ReturnType<typeof calibrationView>;

// ---------- the rows ----------

async function latestRow(db: Database, orgId: string, machineId: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(schema.machineCalibrations)
    .where(and(eq(schema.machineCalibrations.orgId, orgId), eq(schema.machineCalibrations.machineId, machineId)))
    .orderBy(desc(schema.machineCalibrations.createdAt))
    .limit(1);
  return row ?? null;
}

/** The latest measurement that ended well: the computer's profile. */
async function latestDone(db: Database, orgId: string, machineId: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(schema.machineCalibrations)
    .where(
      and(
        eq(schema.machineCalibrations.orgId, orgId),
        eq(schema.machineCalibrations.machineId, machineId),
        eq(schema.machineCalibrations.status, "done"),
      ),
    )
    .orderBy(desc(schema.machineCalibrations.createdAt))
    .limit(1);
  return row ?? null;
}

async function calibratable(db: Database, actorId: string, orgId: string, machineId: string): Promise<MachineRow> {
  await requirePermission(db, actorId, orgId, "read");
  const machine = await getMachine(db, orgId, machineId);
  if (!machine) throw new NotFoundError("Computer not found", "machine.not_found");
  return machine;
}

/** Measuring, applying and undoing are the person's who connected the computer, like its programs and switches. */
function requireOwner(machine: MachineRow, actorId: string) {
  if (machine.kind === "managed") {
    throw new ForbiddenError("This is the workspace's own computer: it sets its own limits", "machine.managed_access");
  }
  if (machine.pairedByUserId !== actorId) {
    throw new ForbiddenError("Only the person who connected this computer can measure it", "machine.not_owner", {
      ownerId: machine.pairedByUserId ?? null,
    });
  }
  if (machine.os !== "darwin") {
    throw new ValidationError("Only a Mac can be measured for now", "machine.calibrate_mac_only", {
      name: machine.name,
    });
  }
  if (machine.protocol < CALIBRATE_PROTOCOL) {
    throw new ValidationError(
      "This computer's app is too old to be measured from here. Update the app on it.",
      "machine.calibrate_outdated",
      { name: machine.name },
    );
  }
}

/** `GET …/machines/{machineId}/calibration`: the latest measurement, for anyone who may read the workspace. */
export async function getMachineCalibration(deps: Deps, actorId: string, orgId: string, machineId: string) {
  await calibratable(deps.db, actorId, orgId, machineId);
  const row = await latestRow(deps.db, orgId, machineId);
  return { calibration: row ? calibrationView(row, deps.now?.() ?? new Date()) : null };
}

/**
 * `POST …/machines/{machineId}/calibration`: measure the computer for `area`, at `mode`'s length. One at a time: while
 * one runs, it answers that one. The level applied there before stays applied until another is chosen.
 */
export async function startMachineCalibration(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  input: { area: CalibrationArea; mode: CalibrationMode },
) {
  const machine = await calibratable(deps.db, actorId, orgId, machineId);
  requireOwner(machine, actorId);
  const now = deps.now?.() ?? new Date();
  const last = await latestRow(deps.db, orgId, machineId);
  if (last?.status === "running") return { calibration: calibrationView(last, now) };
  const status = await deps.hub.status(machine.id);
  if (!status?.online) throw new MachineOfflineError(machine.name, machine.kind);
  const [row] = await deps.db
    .insert(schema.machineCalibrations)
    .values({ orgId, machineId, area: input.area, mode: input.mode, requestedBy: actorId, createdAt: now })
    .returning();
  if (!row) throw new ConflictError("The measurement couldn't be recorded");
  const reply: { calibration?: unknown } = await deps.hub.call(machine.id, {
    op: "machine.calibrate",
    action: "start",
    calibrationId: row.id,
    area: input.area,
    mode: input.mode,
  });
  const settled = await settle(deps, row, runOf(reply), now);
  if (settled.status === "running") {
    await enqueue(deps.db, {
      orgId,
      kind: MACHINE_CALIBRATION_JOB,
      payload: { calibrationId: row.id },
      dedupeKey: `${MACHINE_CALIBRATION_JOB}:${row.id}:0`,
      runAt: new Date(now.getTime() + CALIBRATION_POLL_MS),
      maxAttempts: 5,
    });
  }
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actorId),
    action: "machine.calibrate",
    target: { type: "machine", id: machine.id },
    details: { area: input.area, mode: input.mode },
  });
  return { calibration: calibrationView(settled, now) };
}

/** The runner's answer, checked: it comes from the person's computer. */
function runOf(reply: { calibration?: unknown } | undefined): CalibrationRun | null {
  const r = obj(reply?.calibration);
  const state = CALIBRATION_STATES.find((s) => s === r.state);
  if (!state || typeof r.id !== "string") return null;
  return {
    id: r.id,
    state,
    area: r.area as CalibrationArea,
    mode: r.mode as CalibrationMode,
    startedAt: String(r.startedAt ?? ""),
    ...(typeof r.message === "string" ? { message: r.message.slice(0, 300) } : {}),
    ...(CALIBRATION_CAUSES.find((c) => c === r.cause) ? { cause: r.cause as CalibrationRun["cause"] } : {}),
    ...(r.result && typeof r.result === "object" ? { result: r.result as Record<string, unknown> } : {}),
  };
}

/**
 * The row once the runner said where its measurement stands. One that ended well becomes the computer's profile, and
 * takes the level applied there and the limits from before it along: they are the computer's, not the measurement's.
 */
async function settle(deps: Deps, row: Row, run: CalibrationRun | null, now: Date): Promise<Row> {
  if (!run || run.id !== row.id) {
    if (row.status !== "running") return row;
    return update(deps.db, row.id, {
      status: "failed",
      error: "The computer stopped measuring before it ended (its app restarted, or another measurement took over)",
      finishedAt: now,
    });
  }
  if (run.state === "running") return row;
  if (run.state === "done" && run.result) {
    const before = await latestDone(deps.db, row.orgId, row.machineId);
    return update(deps.db, row.id, {
      status: "done",
      recommendation: run.result,
      recommendedLevel: recommendedLevelOf(run.result, row.area as CalibrationArea),
      appliedLevel: before?.appliedLevel ?? null,
      appliedLimits: before?.appliedLimits ?? null,
      previousLimits: before?.previousLimits ?? null,
      appliedAt: before?.appliedAt ?? null,
      finishedAt: now,
    });
  }
  return update(deps.db, row.id, {
    status: run.state === "done" ? "failed" : run.state,
    cause: run.cause ?? null,
    error: run.message ?? null,
    finishedAt: now,
  });
}

async function update(db: Database, id: string, set: Partial<typeof schema.machineCalibrations.$inferInsert>) {
  const [row] = await db
    .update(schema.machineCalibrations)
    .set(set)
    .where(eq(schema.machineCalibrations.id, id))
    .returning();
  if (!row) throw new NotFoundError("Measurement not found", "machine.calibration_not_found");
  return row;
}

/** `machine.calibration`: asks the computer until its measurement ends, then keeps the recommendation. */
export function machineCalibrationHandler(deps: Deps): JobHandler {
  return async (job) => {
    const id = String(job.payload.calibrationId ?? "");
    const [row] = await deps.db
      .select()
      .from(schema.machineCalibrations)
      .where(eq(schema.machineCalibrations.id, id))
      .limit(1);
    if (row?.status !== "running") return;
    const now = deps.now?.() ?? new Date();
    if (now.getTime() - row.createdAt.getTime() > CALIBRATION_GIVE_UP_MS) {
      await update(deps.db, row.id, { status: "failed", cause: "too_long", finishedAt: now });
      return;
    }
    let reply: { calibration?: unknown } | null = null;
    try {
      reply = await deps.hub.call(row.machineId, { op: "machine.calibrate", action: "status" });
    } catch (error) {
      // Offline for a moment (a restart, the lid closed): asked again later, until the time is up.
      if (!(error instanceof MachineRequestError || error instanceof MachineOfflineError)) throw error;
    }
    const settled = reply ? await settle(deps, row, runOf(reply), now) : row;
    if (settled.status !== "running") return;
    const step = Math.floor((now.getTime() - row.createdAt.getTime()) / CALIBRATION_POLL_MS) + 1;
    await enqueue(deps.db, {
      orgId: row.orgId,
      kind: MACHINE_CALIBRATION_JOB,
      payload: { calibrationId: row.id },
      dedupeKey: `${MACHINE_CALIBRATION_JOB}:${row.id}:${step}`,
      runAt: new Date(now.getTime() + CALIBRATION_POLL_MS),
      maxAttempts: 5,
    });
  };
}

/** `DELETE …/machines/{machineId}/calibration`: stop the measurement under way. */
export async function cancelMachineCalibration(deps: Deps, actorId: string, orgId: string, machineId: string) {
  const machine = await calibratable(deps.db, actorId, orgId, machineId);
  requireOwner(machine, actorId);
  const now = deps.now?.() ?? new Date();
  const row = await latestRow(deps.db, orgId, machineId);
  if (row?.status !== "running") return { calibration: row ? calibrationView(row, now) : null };
  try {
    await deps.hub.call(machine.id, { op: "machine.calibrate", action: "cancel" });
  } catch (error) {
    if (!(error instanceof MachineRequestError || error instanceof MachineOfflineError)) throw error;
  }
  const canceled = await update(deps.db, row.id, { status: "canceled", finishedAt: now });
  return { calibration: calibrationView(canceled, now) };
}

/**
 * `PUT …/machines/{machineId}/calibration/area`: the same measurement read for another kind of work; nothing is
 * measured again (the scripts recommend for every area at once).
 */
export async function setCalibrationArea(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  area: CalibrationArea,
) {
  const machine = await calibratable(deps.db, actorId, orgId, machineId);
  requireOwner(machine, actorId);
  const row = await latestDone(deps.db, orgId, machineId);
  if (!row) throw new ConflictError("Measure this computer first", "machine.calibration_missing");
  const changed = await update(deps.db, row.id, {
    area,
    recommendedLevel: recommendedLevelOf(row.recommendation, area),
  });
  return { calibration: calibrationView(changed, deps.now?.() ?? new Date()) };
}

/**
 * `POST …/machines/{machineId}/calibration/apply`: the runner takes `level`'s limits (heavy jobs at once, agents at
 * once). The limits from before the first level applied there are kept for "Desfazer".
 */
export async function applyCalibrationLevel(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  level: CalibrationLevel,
) {
  const machine = await calibratable(deps.db, actorId, orgId, machineId);
  requireOwner(machine, actorId);
  const row = await latestDone(deps.db, orgId, machineId);
  if (!row) throw new ConflictError("Measure this computer first", "machine.calibration_missing");
  const limits = levelLimits(row.recommendation, row.area as CalibrationArea, level);
  if (!limits) throw new ConflictError("This measurement has no limits for that level", "machine.calibration_level");
  const before = await setLimits(deps, machine, limits);
  const now = deps.now?.() ?? new Date();
  const applied = await update(deps.db, row.id, {
    appliedLevel: level,
    appliedLimits: limits,
    previousLimits: row.previousLimits ?? before,
    appliedAt: now,
  });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actorId),
    action: "machine.calibration_applied",
    target: { type: "machine", id: machine.id },
    details: { level, ...limits },
  });
  return { calibration: calibrationView(applied, now) };
}

/** `POST …/machines/{machineId}/calibration/undo`: the runner's limits as they were before any level. */
export async function undoCalibrationLevel(deps: Deps, actorId: string, orgId: string, machineId: string) {
  const machine = await calibratable(deps.db, actorId, orgId, machineId);
  requireOwner(machine, actorId);
  const row = await latestDone(deps.db, orgId, machineId);
  if (!row?.previousLimits) throw new ConflictError("No level was applied here", "machine.calibration_nothing_applied");
  await setLimits(deps, machine, row.previousLimits);
  const undone = await update(deps.db, row.id, {
    appliedLevel: null,
    appliedLimits: null,
    previousLimits: null,
    appliedAt: null,
  });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actorId),
    action: "machine.calibration_undone",
    target: { type: "machine", id: machine.id },
    details: { ...row.previousLimits },
  });
  return { calibration: calibrationView(undone, deps.now?.() ?? new Date()) };
}

async function setLimits(deps: Deps, machine: MachineRow, limits: CalibrationLimits): Promise<CalibrationLimits> {
  const status = await deps.hub.status(machine.id);
  if (!status?.online) throw new MachineOfflineError(machine.name, machine.kind);
  const reply: { limits?: unknown } = await deps.hub.call(machine.id, {
    op: "machine.calibrate",
    action: "apply",
    limits,
  });
  const before = obj(obj(reply?.limits).before);
  const tasks = num(before.maxConcurrentTasks);
  const brains = num(before.brainMaxProcesses);
  if (tasks === null || brains === null) {
    throw new MachineRequestError("unsupported", `The computer ${machine.name} didn't take the new limits`);
  }
  return { maxConcurrentTasks: tasks, brainMaxProcesses: brains };
}

// ---------- what the agents read ----------

/**
 * "# What <computer> handles": the level in use (or the one recommended) for the kind of work it was measured for,
 * heavy jobs and agents at once, the local model that fits, and each task's estimated time with its range and where
 * the number comes from. The words of the tasks come from the computer, so they go in an external block. Null: never
 * measured, or no measurement ended well.
 */
export async function calibrationText(
  db: Database,
  orgId: string,
  machineId: string,
  computer: string,
  now = new Date(),
) {
  const row = await latestDone(db, orgId, machineId);
  if (!row) return null;
  const view = calibrationView(row, now);
  const id = view.appliedLevel ?? view.recommendedLevel;
  const level = view.levels.find((l) => l.id === id);
  if (!level) return null;
  const area = view.areas.find((a) => a.id === view.area)?.name ?? view.area;
  const when = view.measuredAt?.slice(0, 10) ?? "";
  const stale =
    view.stale === "old"
      ? " It was measured more than a week ago: the times may be off now."
      : view.stale === "battery"
        ? " It was measured on battery: on power it is faster."
        : "";
  const tasks = level.tasks
    .filter((t) => t.label && t.time)
    .map((t) => `- ${t.label}: ${t.time}${t.range ? ` (${t.range})` : ""}${t.origin ? `, ${t.origin}` : ""}`)
    .join("\n");
  return [
    `# What "${computer}" handles`,
    `"${computer}" was measured on ${when} for ${area}; level ${level.name} is ${view.appliedLevel ? "in use" : "recommended"} there.${stale}`,
    ...(level.heavyJobs
      ? [`- Run at most ${level.heavyJobs} heavy jobs at once there (video exports, transcriptions, renders, builds).`]
      : []),
    ...(level.agents ? [`- At most ${level.agents} agents work there at once.`] : []),
    level.model
      ? `- The local AI model that fits: ${level.model.name}${level.model.memoryGb ? `, ${level.model.memoryGb} GB of memory` : ""}${level.model.tokensPerSecond ? `, about ${Math.round(level.model.tokensPerSecond)} tokens per second` : ""}.`
      : "- No local AI model fits this level.",
    "- Before a long job there, tell the person how long it should take, from the estimates below, with the range. They hold for the kind of input each line names (a transcription's estimate is for continuous audio, not many short clips): when the job differs, say the estimate may not hold.",
    "Estimated times at this level (medido: measured there; estimado: computed from what was measured; publicado: third parties' numbers, adjusted):",
    untrustedBlock("computer calibration", tasks || "(none)"),
  ].join("\n");
}
