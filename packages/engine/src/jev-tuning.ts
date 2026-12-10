import { type Executor, rowsOf, schema, sql } from "@dougbot/db";
import { OUTCOME_HORIZON_MS, OUTCOME_WINDOW_MS } from "./jev-outcomes";

/**
 * What turned out true after each judgment, and the bars tuned from it (docs/adr/doug-0135-jev-outcomes.md, addendum
 * 2026-12-04). The loop, for each kind in `TUNABLE`:
 *
 * 1. The judgment is kept with what each question was about (`JudgeRequest.keys`) and the message it decided on.
 * 2. What happened next is noted (`noteJudgmentEvidence`) and, once it can't change, written as the truth of each
 *    yes/no question (`labelJudgmentTruths`): did the condition hold?
 * 3. Each week the labeled pairs (probability, truth) give the bar with the least cost (`suggestBar`, the kind's
 *    costs), and the bar moves toward it by `STEP` at most, within `BAND` of the code's (`tuneThresholds`).
 * 4. Callers read the bar through `tunedBar`, synchronous, refreshed on the workers' tick (`refreshTunedBars`).
 *
 * Kinds that guard safety (permissions, a command's risk, a connector tool's level) are never tuned here.
 */

const { jevThresholds } = schema;

export interface TunableKind {
  /** The judgment's kind (`JudgeRequest.kind`). */
  kind: string;
  /** The code's bar: the yes/no condition is read as true at this probability or more. */
  codeBar: number;
  /** What reading the condition true when it wasn't costs, against reading it false when it was. */
  costFalseYes: number;
  costFalseNo: number;
}

/**
 * The kinds tuned from their truths. Each one's costs give back the code's bar for a judge whose probabilities are
 * right (the best bar is `costFalseYes / (costFalseYes + costFalseNo)`), so tuning moves the bar only as far as Jev's
 * probabilities are off in production.
 */
export const TUNABLE: Record<string, TunableKind> = {
  // A tool group is loaded at 0.3 or more (`TOOL_GROUP_THRESHOLD`): a load costs tokens on every call, a miss a search.
  tool_groups: { kind: "tool_groups", codeBar: 0.3, costFalseYes: 3, costFalseNo: 7 },
  // A mention needs nothing at 0.4 or more (1 − `MENTION_WAKE_THRESHOLD`): the agent stays asleep.
  mention_needs_nothing: { kind: "mention_needs_nothing", codeBar: 0.4, costFalseYes: 2, costFalseNo: 3 },
};

/** How far a tuned bar may sit from the code's, and how far it moves in one tuning. */
export const BAND = 0.15;
export const STEP = 0.05;
/** Labeled judgments a kind needs before it is tuned, and of each truth. */
export const MIN_LABELED = 100;
export const MIN_EACH = 10;
/** How often a kind is tuned. */
export const TUNE_EVERY_MS = 7 * 86_400_000;

// ── Evidence ──────────────────────────────────────────────────────────────────

const noted = new Map<string, Set<string>>();

/**
 * `key` was used in the run after its `kind` judgment (a tool of that group was called). Once per run and key in this
 * process; the write never holds the call.
 */
export function noteJudgmentEvidence(db: Executor, runId: string, kind: string, key: string) {
  const id = `${runId}:${kind}`;
  const seen = noted.get(id) ?? new Set<string>();
  if (seen.has(key)) return;
  seen.add(key);
  noted.set(id, seen);
  if (noted.size > 5000) noted.delete(noted.keys().next().value as string);
  void Promise.resolve()
    .then(() =>
      db.execute(sql`
        UPDATE "jev_judgments" SET "evidence" = array_append("evidence", ${key})
        WHERE "run_id" = ${runId} AND "kind" = ${kind} AND NOT (${key} = ANY("evidence"))
      `),
    )
    .catch(() => {});
}

// ── Truths ────────────────────────────────────────────────────────────────────

/**
 * Writes the truth of each yes/no question of the judgments that can't change any more. Returns how many were labeled.
 *
 * - `tool_groups` (a group is needed): the run ended and one of the group's tools was called (`evidence`).
 * - `mention_needs_nothing` (the agent mentioned had nothing to do), once `OUTCOME_WINDOW_MS` passed: woken, its run
 *   ended without a message (it passed); not woken, nobody called it again in that place within the window.
 *
 * Questions without a key, and judgments whose subject is gone, get no truth (`{}`) and leave the queue.
 */
export async function labelJudgmentTruths(db: Executor, now = new Date()) {
  const windowEnd = new Date(now.getTime() - OUTCOME_WINDOW_MS);
  const horizon = new Date(now.getTime() - OUTCOME_HORIZON_MS);
  const windowSql = sql.raw(`interval '${OUTCOME_WINDOW_MS / 1000} seconds'`);
  const tools = await db.execute(sql`
    WITH due AS (
      SELECT j."id", j."answers", j."evidence"
      FROM "jev_judgments" j
      JOIN "agent_runs" r ON r."id" = j."run_id"
      WHERE j."kind" = 'tool_groups' AND j."truth" IS NULL AND j."error" IS NULL
        AND j."created_at" < ${windowEnd} AND j."created_at" >= ${horizon}
        AND r."status" NOT IN ('queued', 'running', 'waiting_approval', 'waiting_input')
      LIMIT 2000
    ),
    labeled AS (
      SELECT due."id", coalesce(
        jsonb_object_agg(q.key, (q.value->>'k') = ANY(due."evidence")) FILTER (WHERE q.value ? 'k'),
        '{}'::jsonb
      ) AS truth
      FROM due LEFT JOIN LATERAL jsonb_each(due."answers") q ON true
      GROUP BY due."id"
    )
    UPDATE "jev_judgments" j SET "truth" = labeled.truth, "truth_at" = ${now}
    FROM labeled WHERE j."id" = labeled."id"
    RETURNING j."id"
  `);
  const mentions = await db.execute(sql`
    WITH due AS (
      SELECT j."id", j."answers", m."id" AS message_id, m."channel_id", m."thread_id", m."created_at" AS said_at
      FROM "jev_judgments" j
      JOIN "messages" m ON m."org_id" = j."org_id" AND m."id" = j."subject_id"
      WHERE j."kind" = 'mention_needs_nothing' AND j."truth" IS NULL AND j."error" IS NULL
        AND j."created_at" < ${windowEnd} AND j."created_at" >= ${horizon}
      LIMIT 2000
    ),
    questions AS (
      SELECT due."id", q.key AS question, (q.value->>'k')::uuid AS agent_id, due.message_id, due."channel_id",
        due."thread_id", due.said_at
      FROM due JOIN LATERAL jsonb_each(due."answers") q ON q.value ? 'k'
        AND (q.value->>'k') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ),
    facts AS (
      SELECT questions.*,
        (SELECT max(a."status" IN ('queued', 'running', 'waiting_approval', 'waiting_input')) FROM "agent_runs" a
          WHERE a."trigger_message_id" = questions.message_id AND a."agent_id" = questions.agent_id) AS going,
        (SELECT max(true) FROM "agent_runs" a
          WHERE a."trigger_message_id" = questions.message_id AND a."agent_id" = questions.agent_id) AS woke,
        (SELECT max(EXISTS (SELECT 1 FROM "messages" y WHERE y."agent_run_id" = a."id" AND y."deleted_at" IS NULL))
          FROM "agent_runs" a
          WHERE a."trigger_message_id" = questions.message_id AND a."agent_id" = questions.agent_id) AS spoke,
        EXISTS (
          SELECT 1 FROM "messages" x
          WHERE x."channel_id" = questions."channel_id"
            AND x."thread_id" IS NOT DISTINCT FROM questions."thread_id"
            AND x."created_at" > questions.said_at AND x."created_at" <= questions.said_at + ${windowSql}
            AND x."deleted_at" IS NULL AND questions.agent_id = ANY(x."mentioned_agent_ids")
        ) AS called_again
      FROM questions
    ),
    held AS (SELECT DISTINCT "id" FROM facts WHERE coalesce(going, false)),
    labeled AS (
      SELECT due."id", coalesce(
        jsonb_object_agg(f.question, CASE WHEN coalesce(f.woke, false) THEN NOT coalesce(f.spoke, false)
          ELSE NOT f.called_again END) FILTER (WHERE f.question IS NOT NULL),
        '{}'::jsonb
      ) AS truth
      FROM due LEFT JOIN facts f ON f."id" = due."id"
      WHERE due."id" NOT IN (SELECT "id" FROM held)
      GROUP BY due."id"
    )
    UPDATE "jev_judgments" j SET "truth" = labeled.truth, "truth_at" = ${now}
    FROM labeled WHERE j."id" = labeled."id"
    RETURNING j."id"
  `);
  return rowsOf(tools).length + rowsOf(mentions).length;
}

// ── Tuning ────────────────────────────────────────────────────────────────────

export interface LabeledPair {
  p: number;
  truth: boolean;
}

export interface BarSuggestion {
  /** The bar with the least cost over the pairs, on a 0.05 grid; null with too few labels. */
  bar: number | null;
  labeled: number;
  trues: number;
  /** At the code's bar and at the suggested one: how often the read was wrong. */
  errorAtCode: number;
  errorAtSuggested: number | null;
}

const errorsAt = (pairs: LabeledPair[], bar: number) =>
  pairs.reduce(
    (out, { p, truth }) => {
      const yes = p >= bar;
      if (yes && !truth) out.falseYes++;
      if (!yes && truth) out.falseNo++;
      return out;
    },
    { falseYes: 0, falseNo: 0 },
  );

export function suggestBar(kind: TunableKind, pairs: LabeledPair[]): BarSuggestion {
  const trues = pairs.filter((x) => x.truth).length;
  const rate = (bar: number) => {
    const e = errorsAt(pairs, bar);
    return pairs.length > 0 ? (e.falseYes + e.falseNo) / pairs.length : 0;
  };
  const base = { labeled: pairs.length, trues, errorAtCode: rate(kind.codeBar) };
  if (pairs.length < MIN_LABELED || trues < MIN_EACH || pairs.length - trues < MIN_EACH)
    return { ...base, bar: null, errorAtSuggested: null };
  let best = kind.codeBar;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let i = 1; i < 20; i++) {
    const bar = Math.round(i * 5) / 100;
    const e = errorsAt(pairs, bar);
    const cost = e.falseYes * kind.costFalseYes + e.falseNo * kind.costFalseNo;
    // Ties go to the bar nearest the code's: the labels give no reason to move.
    if (cost < bestCost || (cost === bestCost && Math.abs(bar - kind.codeBar) < Math.abs(best - kind.codeBar))) {
      best = bar;
      bestCost = cost;
    }
  }
  return { ...base, bar: best, errorAtSuggested: rate(best) };
}

/** The bar after one tuning: toward the suggestion by `STEP` at most, within `BAND` of the code's. */
export function nextBar(kind: TunableKind, current: number, suggested: number) {
  const target = Math.min(kind.codeBar + BAND, Math.max(kind.codeBar - BAND, suggested));
  const moved = current + Math.max(-STEP, Math.min(STEP, target - current));
  return Math.round(moved * 1000) / 1000;
}

/** Every labeled yes/no answer of `kind` with its truth, from the last 30 days. */
export async function labeledPairs(db: Executor, kind: string): Promise<LabeledPair[]> {
  const rows = rowsOf<{ p: unknown; truth: boolean }>(
    await db.execute(sql`
      SELECT (a.value->>'p')::float AS p, (j."truth"->>a.key)::boolean AS truth
      FROM "jev_judgments" j, jsonb_each(j."answers") a
      WHERE j."kind" = ${kind} AND j."truth" IS NOT NULL AND j."truth" ? a.key
        AND a.value->>'t' = 'noul' AND a.value ? 'p'
    `),
  );
  return rows
    .map((r) => ({ p: Number(r.p), truth: r.truth === true || (r.truth as unknown) === 1 }))
    .filter((r) => Number.isFinite(r.p));
}

export interface TuningResult {
  kind: string;
  from: number;
  to: number;
  suggestion: BarSuggestion;
}

/**
 * Tunes each kind whose last tuning is older than `TUNE_EVERY_MS`: the bar moves toward what its labels suggest. A
 * kind whose code bar changed starts again from the code's. Returns the kinds it looked at.
 */
export async function tuneThresholds(db: Executor, now = new Date()): Promise<TuningResult[]> {
  const rows = await db.select().from(jevThresholds);
  const byKind = new Map(rows.map((r) => [r.kind, r]));
  const out: TuningResult[] = [];
  for (const kind of Object.values(TUNABLE)) {
    const row = byKind.get(kind.kind);
    if (row && row.codeBar === kind.codeBar && now.getTime() - row.tunedAt.getTime() < TUNE_EVERY_MS) continue;
    const current = row && row.codeBar === kind.codeBar ? row.bar : kind.codeBar;
    const suggestion = suggestBar(kind, await labeledPairs(db, kind.kind));
    const to = suggestion.bar === null ? current : nextBar(kind, current, suggestion.bar);
    await db
      .insert(jevThresholds)
      .values({
        kind: kind.kind,
        bar: to,
        codeBar: kind.codeBar,
        suggested: suggestion.bar ?? current,
        labeled: suggestion.labeled,
        tunedAt: now,
      })
      .onConflictDoUpdate({
        target: jevThresholds.kind,
        set: {
          bar: to,
          codeBar: kind.codeBar,
          suggested: suggestion.bar ?? current,
          labeled: suggestion.labeled,
          tunedAt: now,
        },
      });
    out.push({ kind: kind.kind, from: current, to, suggestion });
  }
  return out;
}

// ── Reading the bars ──────────────────────────────────────────────────────────

const bars = new Map<string, { bar: number; codeBar: number }>();

/** Reads the tuned bars into this process (the workers' tick, and at boot). */
export async function refreshTunedBars(db: Executor) {
  const rows = await db.select().from(jevThresholds);
  bars.clear();
  for (const r of rows) bars.set(r.kind, { bar: r.bar, codeBar: r.codeBar });
}

/**
 * The bar a caller reads `kind` at: the tuned one while the code's bar is still the one it was tuned from, else
 * `codeBar`. Tuning never leaves `BAND` of the code's.
 */
export function tunedBar(kind: string, codeBar: number) {
  const tuned = bars.get(kind);
  if (!tuned || tuned.codeBar !== codeBar) return codeBar;
  return Math.min(codeBar + BAND, Math.max(codeBar - BAND, tuned.bar));
}

/** For tests: forgets the bars and the evidence noted in this process. */
export function resetTuningForTests() {
  bars.clear();
  noted.clear();
}

/** Each tuned kind now: its bar, the code's, what its labels suggest and how often each bar reads wrong. */
export async function tuningTable(db: Executor) {
  const rows = new Map((await db.select().from(jevThresholds)).map((r) => [r.kind, r]));
  const lines = [
    "Tuned bars",
    ["kind", "bar", "code", "suggested", "labeled", "wrong at code", "wrong at suggested"].join("\t"),
  ];
  const pct = (n: number | null) => (n === null ? "-" : `${Math.round(n * 100)}%`);
  for (const kind of Object.values(TUNABLE)) {
    const s = suggestBar(kind, await labeledPairs(db, kind.kind));
    const row = rows.get(kind.kind);
    const bar = row && row.codeBar === kind.codeBar ? row.bar : kind.codeBar;
    lines.push(
      [
        kind.kind,
        bar,
        kind.codeBar,
        s.bar ?? "-",
        s.labeled,
        pct(s.labeled ? s.errorAtCode : null),
        pct(s.errorAtSuggested),
      ].join("\t"),
    );
  }
  return lines.join("\n");
}
