import { keyLacksModel, modelInfo, ProviderError, siblingModels } from "@talos/providers";

/**
 * Models a key can't answer with for now (docs/adr/doug-0122): its daily quota is spent, or the provider doesn't offer
 * the model to it. Kept per workspace, key and model (`apiFailureKey`) so an "Automático" agent's next run goes
 * straight to another model of the same key. In memory, as the other provider holds (ADR doug-0094): after a restart
 * one refused call teaches it again.
 */
/** `renews`: when the provider said a spent quota comes back. */
const spent = new Map<string, { until: number; lacked: boolean; overloaded?: true; renews?: number }>();

/** How long a model stays aside when the provider didn't say when it has room again. */
export const SPENT_MODEL_MS = 60 * 60_000;

/** A refusal of the model itself: its quota is spent, or (no quota named) the provider says it has no such model. */
export function noteSpentModel(key: string, error: Pick<ProviderError, "quota" | "status">, now = Date.now()) {
  const renews = error.quota?.retryAt;
  const lacked = !error.quota || keyLacksModel(error);
  spent.set(key, { until: renews ?? now + SPENT_MODEL_MS, lacked, ...(renews && !lacked ? { renews } : {}) });
}

/**
 * How long an overloaded model (a 5xx "overloaded" or "unavailable") stays aside for "Automático": long enough that the
 * next runs don't hit it again, short enough to come back once the provider has room (docs/adr/doug-0122, addendum
 * 2026-12-04).
 */
export const OVERLOADED_MODEL_MS = 10 * 60_000;

/**
 * How long a model standing in for "Automático"'s pick has to produce its first output before the run gives it up: one
 * took over 11 minutes with nothing said and nobody told. A model that is going to answer starts well within this, even
 * thinking first; a person's own pick is never cut (docs/adr/doug-0122, addendum 2026-12-04).
 */
export const SUBSTITUTE_FIRST_OUTPUT_MS = 90_000;

/**
 * The same for "Automático"'s own pick, twice as long: it may be thinking at its largest size, and Gemini sends nothing
 * while it thinks. Only where another model of the key could still answer (docs/adr/doug-0122, addendum 2026-12-04).
 */
export const PICK_FIRST_OUTPUT_MS = 180_000;

/**
 * An "Automático" model the provider says is overloaded: aside for a while, never as one with no quota or one the key
 * lacks. A quota known to be spent outlasts it.
 */
export function noteOverloadedModel(key: string, now = Date.now()) {
  if (modelOutOfQuota(key, now)) return;
  spent.set(key, { until: now + OVERLOADED_MODEL_MS, lacked: false, overloaded: true });
}

export function modelSpent(key: string, now = Date.now()): boolean {
  const held = spent.get(key);
  if (!held) return false;
  if (held.until > now) return true;
  spent.delete(key);
  return false;
}

/** Aside for more than a passing reason: its quota is spent, or the key lacks it. */
export const modelOutOfQuota = (key: string, now = Date.now()): boolean =>
  modelSpent(key, now) && !spent.get(key)?.overloaded;

/**
 * Of `models`, those the key may still have quota of, the one that failed longest ago first: what is left to ask when
 * none is free (docs/adr/doug-0122, addendum 2026-12-04). `failedUntil`: where another passing hold on a key ends.
 */
export function modelsStillInQuota(
  models: string[],
  keyOf: (model: string) => string,
  failedUntil: (key: string) => number = () => 0,
): string[] {
  const overloadedUntil = (key: string) => (modelSpent(key) && spent.get(key)?.overloaded ? spent.get(key)?.until : 0);
  return models
    .filter((model) => !modelOutOfQuota(keyOf(model)))
    .map((model) => ({ model, until: Math.max(overloadedUntil(keyOf(model)) ?? 0, failedUntil(keyOf(model))) }))
    .sort((a, b) => a.until - b.until)
    .map((m) => m.model);
}

/** Of `keys`, those waiting on a quota that comes back, the one that renews first ahead; unsaid renewals last. */
function awaitingQuota(keys: string[], now = Date.now()) {
  return keys
    .filter((key) => modelOutOfQuota(key, now) && !spent.get(key)?.lacked)
    .map((key) => ({ key, renews: spent.get(key)?.renews }))
    .sort((a, b) => (a.renews ?? Number.MAX_SAFE_INTEGER) - (b.renews ?? Number.MAX_SAFE_INTEGER));
}

/**
 * Of `models`, those out of a quota that comes back (never one the key lacks), the soonest renewal first: what a run
 * asks once each when nothing else is left, since a quota may be back well before the memory ends
 * (docs/adr/doug-0122, addendum 2026-12-04).
 */
export function modelsRenewing(models: string[], keyOf: (model: string) => string): string[] {
  return awaitingQuota(models.map(keyOf)).flatMap(({ key }) => models.find((m) => keyOf(m) === key) ?? []);
}

/**
 * The spent quota a run with nothing left to ask waits for: its last refusal's, unless another of its models (`keys`)
 * renews sooner, or the last was a model the key doesn't offer (`lacked`), which renews nothing and never decides this
 * (docs/adr/doug-0122, addendum 2026-12-04). Returns `error` itself when it is the one to wait for, else one standing
 * for the other quota; null when there is no quota to wait for.
 */
export function quotaToWaitFor(error: ProviderError, lacked: boolean, keys: string[]): ProviderError | null {
  const own = lacked ? undefined : error.quota;
  const [other] = awaitingQuota(keys);
  const sooner = other?.renews !== undefined && (own?.retryAt === undefined || other.renews < own.retryAt);
  if (!other || (own && !sooner)) return error.quota ? error : null;
  const waits = new ProviderError("daily limit of a model reached at the provider", true, 429);
  waits.quota = other.renews === undefined ? {} : { retryAt: other.renews };
  waits.provider = error.provider;
  waits.platformKey = error.platformKey;
  return waits;
}

/** Aside because the key can't answer with it at all (`keyLacksModel`): even a fixed model gives way. */
export const modelLacked = (key: string, now = Date.now()): boolean =>
  modelSpent(key, now) && spent.get(key)?.lacked === true;

/**
 * The models this workspace's keys can't answer with at all for now (`modelLacked`): the pickers offer none of them.
 * `keys`: its live keys. With several keys of one provider only a model every one of them was refused counts, since the
 * refusal says nothing of the others.
 */
export function lackedModelsOf(
  orgId: string,
  keys: readonly { id: string; provider: string }[],
  now = Date.now(),
): string[] {
  const prefix = `api:${orgId}:`;
  const refused = new Map<string, Set<string>>();
  for (const key of spent.keys()) {
    if (!key.startsWith(prefix) || !modelLacked(key, now)) continue;
    // `api:<org>:<credential or "platform">:<model>`; a model's id may hold ":" itself.
    const rest = key.slice(prefix.length);
    const at = rest.indexOf(":");
    const model = rest.slice(at + 1);
    refused.set(model, (refused.get(model) ?? new Set()).add(rest.slice(0, at)));
  }
  return [...refused].flatMap(([model, scopes]) => {
    const own = keys.filter((k) => k.provider === modelInfo(model)?.provider);
    return own.length <= 1 || own.every((k) => scopes.has(k.id)) ? [model] : [];
  });
}

/** A turn answered on it, or the workspace's keys changed (`orgId`): try again. */
export function forgetSpentModel(key: string) {
  spent.delete(key);
}

export function forgetSpentModels(orgId?: string) {
  for (const key of spent.keys()) if (!orgId || key.startsWith(`api:${orgId}:`)) spent.delete(key);
}

/**
 * The model a run thinks with when its own is set aside ("Automático"'s pick, or a fixed model the key lacks): the first
 * of its provider's others that isn't; with all aside, the overloaded one that failed longest ago rather than one with
 * no quota; for a model the key doesn't offer, the one whose quota renews first, since asking for it again can only be
 * refused; the model itself otherwise. `keyOf` is the hold's key for a model on the same credential.
 */
export function unspentModel(model: string, keyOf: (model: string) => string, held: (key: string) => boolean): string {
  if (!modelSpent(keyOf(model))) return model;
  const free = siblingModels(model).filter((m) => !modelSpent(keyOf(m)));
  const again = () => modelsStillInQuota([model, ...siblingModels(model)], keyOf)[0];
  const renewing = () => {
    if (!modelLacked(keyOf(model))) return undefined;
    const [first] = awaitingQuota(siblingModels(model).map(keyOf));
    return siblingModels(model).find((m) => keyOf(m) === first?.key);
  };
  return free.find((m) => !held(keyOf(m))) ?? free[0] ?? again() ?? renewing() ?? model;
}
