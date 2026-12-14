import { and, type Executor, eq, schema } from "@talos/db";
import {
  isOpencodeFreeModel,
  MODEL_LIMIT_HOLD_MS,
  OPENCODE_DEFAULT_MODEL,
  OPENCODE_FREE_MODELS,
} from "@talos/providers/plans";

/**
 * OpenCode's free models stand in for each other (docs/adr/doug-0122, addendum 2026-12-10): a free model at its limit
 * hands the turn to the next free model of the same computer, so a person who can't pay keeps talking while one
 * model's cap renews. Free for free, the cost never changes, so a person's own pick gives way too; it comes back as
 * soon as its limit is over. Kept in memory per computer, account and model, as the other model holds
 * (`model-quota.ts`): after a restart one refused turn teaches it again.
 */
const spent = new Map<string, number>();

const keyOf = (machineId: string, accountId: string | null | undefined, model: string) =>
  `${machineId}|${accountId ?? ""}|${model}`;

/**
 * The free model a turn runs: the one chosen when it is free; with none chosen ("Automático" or empty) on the free
 * tier (no account), OpenCode's CLI default. Null when the turn isn't on a free model.
 */
export function freeModelOf(model: string | null | undefined, accountId: string | null | undefined): string | null {
  if (model && model.toLowerCase() !== "auto") return isOpencodeFreeModel(model) ? model : null;
  return accountId ? null : OPENCODE_DEFAULT_MODEL;
}

/** A free model refused at its limit: aside until `resetsAt`, else `MODEL_LIMIT_HOLD_MS`. */
export function noteSpentFreeModel(
  machineId: string,
  accountId: string | null | undefined,
  model: string,
  resetsAt?: string,
  now = Date.now(),
) {
  const until = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  spent.set(keyOf(machineId, accountId, model), until > now ? until : now + MODEL_LIMIT_HOLD_MS);
}

export function freeModelHeld(
  machineId: string,
  accountId: string | null | undefined,
  model: string,
  now = Date.now(),
): boolean {
  const key = keyOf(machineId, accountId, model);
  const until = spent.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  spent.delete(key);
  return false;
}

/** A turn on the model went through: it isn't spent any more. */
export function forgetSpentFreeModel(machineId: string, accountId: string | null | undefined, model: string) {
  spent.delete(keyOf(machineId, accountId, model));
}

/** For tests. */
export function resetFreeModelRotation() {
  spent.clear();
}

export interface FreeModel {
  id: string;
  label: string;
}

/** OpenCode's free models on a computer: what its CLI listed as free, else OpenCode's own free list, in that order. */
export async function freeModelsOn(db: Executor, orgId: string, machineId: string): Promise<FreeModel[]> {
  const [row] = await db
    .select({ executors: schema.machines.executors })
    .from(schema.machines)
    .where(and(eq(schema.machines.orgId, orgId), eq(schema.machines.id, machineId)));
  const listed = (row?.executors.opencode?.models ?? []).filter((m) => m.free === true || isOpencodeFreeModel(m.id));
  const models = listed.length ? listed : OPENCODE_FREE_MODELS;
  return models.map((m) => ({ id: m.id, label: freeModelLabel(m.id, m.label) }));
}

/** What people call a free model: its listed label, else its id without `opencode/`. */
export function freeModelLabel(id: string, label?: string): string {
  return label || OPENCODE_FREE_MODELS.find((m) => m.id === id)?.label || id.replace(/^opencode\//, "");
}

/**
 * The free model that answers in place of `from`: the first of `models` after it, round the list, that isn't held.
 * Null when every other one is at its limit too.
 */
export function nextFreeModel(
  machineId: string,
  accountId: string | null | undefined,
  from: string,
  models: readonly FreeModel[],
  now = Date.now(),
): FreeModel | null {
  const at = models.findIndex((m) => m.id === from);
  const order = at < 0 ? models : [...models.slice(at + 1), ...models.slice(0, at)];
  return order.find((m) => m.id !== from && !freeModelHeld(machineId, accountId, m.id, now)) ?? null;
}
