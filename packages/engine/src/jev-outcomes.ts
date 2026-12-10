import { type Executor, lt, rowsOf, schema, sql } from "@dougbot/db";
import type { Judge, JudgeAnswer } from "./judge";

/**
 * Whether Jev was right (docs/adr/doug-0135-jev-outcomes.md). Two records, numbers only:
 *
 * - Every judgment (`withJudgmentLog`): its kind, the judge asked, how long it took, why it failed (a word of
 *   `JUDGMENT_ERRORS`) and its answers as probabilities and listed options. Never the message or the question.
 * - Every routing decision's outcome (`labelRoutingOutcomes`), read from what happened next in the conversation.
 *
 * `jevReport` reads both: volume, fallbacks, failures, latency and how often the judge was unsure, by kind; and how
 * often the router's pick held, by strategy. The thresholds callers act on are tuned from it, never by it.
 */

const { jevJudgments } = schema;
type JudgmentAnswerRow = schema.JudgmentAnswerRow;

/** Why a judgment failed, a listed word (never the error's text). */
export const JUDGMENT_ERRORS = [
  "off",
  "capped",
  "calibrated",
  "vision",
  "no_model",
  "timeout",
  "refused",
  "limited",
  "down",
  "bad_answer",
  "failed",
] as const;
export type JudgmentError = (typeof JUDGMENT_ERRORS)[number];

export function judgmentErrorOf(error: unknown): JudgmentError {
  const name = (error as { name?: unknown } | null)?.name;
  const message = error instanceof Error ? error.message : String(error);
  if (name === "JevOffError") return "off";
  if (message === "platform_cap") return "capped";
  if (/calibrated judge is required/.test(message)) return "calibrated";
  if (/images and boxes need Jev/.test(message)) return "vision";
  if (/no small model/.test(message)) return "no_model";
  if (/answer with JSON/.test(message)) return "bad_answer";
  if (name === "TimeoutError" || name === "AbortError" || /didn't answer|timed? ?out/i.test(message)) return "timeout";
  const status = Number(/answered (\d{3})/.exec(message)?.[1] ?? 0);
  if (status === 401 || status === 402 || status === 403) return "refused";
  if (status === 429) return "limited";
  if (status >= 500) return "down";
  return "failed";
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const topOf = (probabilities: Record<string, number> | undefined) => {
  const values = Object.values(probabilities ?? {}).filter((v) => typeof v === "number" && Number.isFinite(v));
  return values.length > 0 ? Math.max(...values) : undefined;
};

/** One answer as kept: the numbers that decided, nothing written. */
export function answerRowOf(type: string, answer: JudgeAnswer | undefined): JudgmentAnswerRow {
  const row: JudgmentAnswerRow = { t: type };
  if (!answer) return row;
  let p: number | undefined;
  if (type === "noul") p = answer.noul;
  else if (type === "choice") {
    if (answer.choice) row.c = answer.choice;
    p = (answer.choice ? answer.probabilities?.[answer.choice] : undefined) ?? answer.confidence;
  } else if (type === "score") {
    if (typeof answer.score === "number") row.s = round(answer.score);
    p = topOf(answer.probabilities) ?? answer.confidence;
  } else p = answer.confidence;
  if (typeof p === "number" && Number.isFinite(p)) row.p = round(p);
  return row;
}

/**
 * `judge`, with every judgment it answers or fails kept in `jev_judgments` as `as` (its name by default). The write
 * never holds or fails the judgment. Wrap Jev and the fallback each on its own, so a fallback's answer and the
 * failure that led to it are both kept.
 */
export function withJudgmentLog(judge: Judge, db: Executor, as?: string): Judge {
  const record = (
    request: Parameters<Judge["ask"]>[0],
    started: number,
    error: JudgmentError | null,
    answers: Record<string, JudgeAnswer>,
  ) => {
    const rows: Record<string, JudgmentAnswerRow> = {};
    if (!error)
      for (const [id, question] of Object.entries(request.questions)) {
        rows[id] = answerRowOf(question.type, answers[id]);
        const key = request.keys?.[id];
        if (key) rows[id].k = key;
      }
    void Promise.resolve()
      .then(() =>
        db.insert(jevJudgments).values({
          orgId: request.orgId,
          kind: request.kind,
          judge: as ?? judge.nameFor?.(request.orgId) ?? judge.name,
          error,
          ms: Math.max(0, Math.round(performance.now() - started)),
          answers: rows,
          agentId: request.agentId ?? null,
          runId: request.runId ?? null,
          subjectId: request.subject ?? null,
        }),
      )
      .catch(() => {});
  };
  return {
    get name() {
      return judge.name;
    },
    nameFor: (orgId) => judge.nameFor?.(orgId) ?? judge.name,
    async ask(request) {
      const started = performance.now();
      try {
        const answers = await judge.ask(request);
        record(request, started, null, answers);
        return answers;
      } catch (error) {
        record(request, started, judgmentErrorOf(error), {});
        throw error;
      }
    },
  };
}

/** How long judgments are kept. */
export const JUDGMENTS_KEPT_MS = 30 * 86_400_000;

export async function purgeJudgments(db: Executor, now = new Date()) {
  const gone = await db
    .delete(jevJudgments)
    .where(lt(jevJudgments.createdAt, new Date(now.getTime() - JUDGMENTS_KEPT_MS)))
    .returning({ id: jevJudgments.id });
  return gone.length;
}

// ── Routing outcomes ──────────────────────────────────────────────────────────

/**
 * What a routing decision's outcome may be:
 * - an agent was picked: `kept` (it answered and nobody turned elsewhere), `redirected` (the same person's next message
 *   in the same place, within `OUTCOME_WINDOW_MS`, @mentioned an agent that wasn't picked), `declined` (every picked agent's run
 *   ended done without a message: it passed);
 * - nobody was picked: `quiet` (the person's next message there called no agent), `missed` (it @mentioned one);
 * - `other`: the message wasn't a person's, so nothing tells.
 */
export const ROUTING_OUTCOMES = ["kept", "redirected", "declined", "quiet", "missed", "other"] as const;
export type RoutingOutcome = (typeof ROUTING_OUTCOMES)[number];
/** The outcomes that say the pick was wrong. */
export const WRONG_OUTCOMES: readonly RoutingOutcome[] = ["redirected", "declined", "missed"];

/** How long after a person's message their next one still speaks of the pick. */
export const OUTCOME_WINDOW_MS = 10 * 60_000;
/** Decisions older than this are never labeled: what came after is too far to tell. */
export const OUTCOME_HORIZON_MS = 2 * 86_400_000;

/**
 * Labels the routing decisions whose window has passed. A pick whose runs are still going waits for the next pass.
 * Reads only ids, authors, mentions, times and run states. Returns how many were labeled.
 */
export async function labelRoutingOutcomes(db: Executor, now = new Date()) {
  const windowEnd = new Date(now.getTime() - OUTCOME_WINDOW_MS);
  const horizon = new Date(now.getTime() - OUTCOME_HORIZON_MS);
  const windowSql = sql.raw(`interval '${OUTCOME_WINDOW_MS / 1000} seconds'`);
  const result = await db.execute(sql`
    WITH due AS (
      SELECT d."id", d."selected_agent_ids" AS picked, m."id" AS message_id, m."author_type", m."author_user_id",
        m."channel_id", m."thread_id", m."created_at" AS said_at
      FROM "routing_decisions" d
      JOIN "messages" m ON m."org_id" = d."org_id" AND m."id" = d."message_id"
      WHERE d."outcome" IS NULL AND d."created_at" < ${windowEnd} AND d."created_at" >= ${horizon}
      LIMIT 2000
    ),
    next_call AS (
      SELECT due."id", true AS called, NOT (n."mentioned_agent_ids" <@ due.picked) AS elsewhere
      FROM due
      JOIN (
        SELECT due."id" AS due_id,
          (SELECT x."mentioned_agent_ids" FROM "messages" x
            WHERE x."channel_id" = due."channel_id" AND x."author_type" = 'person'
              AND x."author_user_id" = due."author_user_id"
              AND x."thread_id" IS NOT DISTINCT FROM due."thread_id"
              AND x."created_at" > due.said_at AND x."created_at" <= due.said_at + ${windowSql}
              AND x."deleted_at" IS NULL
            ORDER BY x."created_at" LIMIT 1) AS mentioned_agent_ids
        FROM due
      ) n ON n.due_id = due."id" AND cardinality(n."mentioned_agent_ids") > 0
      WHERE due."author_type" = 'person'
    ),
    runs AS (
      SELECT due."id",
        bool_or(r."status" IN ('queued', 'running', 'waiting_approval', 'waiting_input')) AS going,
        bool_or(r."status" = 'done') AS ended,
        bool_or(EXISTS (SELECT 1 FROM "messages" x WHERE x."agent_run_id" = r."id" AND x."deleted_at" IS NULL)) AS spoke
      FROM due
      JOIN "agent_runs" r ON r."trigger_message_id" = due.message_id AND r."agent_id" = ANY(due.picked)
      GROUP BY due."id"
    ),
    labeled AS (
      SELECT due."id",
        CASE
          WHEN due."author_type" <> 'person' THEN 'other'
          WHEN cardinality(due.picked) = 0 THEN CASE WHEN coalesce(c.called, false) THEN 'missed' ELSE 'quiet' END
          WHEN coalesce(c.elsewhere, false) THEN 'redirected'
          WHEN coalesce(r.going, false) THEN NULL
          WHEN coalesce(r.ended, false) AND NOT coalesce(r.spoke, false) THEN 'declined'
          ELSE 'kept'
        END AS outcome
      FROM due
      LEFT JOIN next_call c ON c."id" = due."id"
      LEFT JOIN runs r ON r."id" = due."id"
    )
    UPDATE "routing_decisions" d SET "outcome" = labeled.outcome, "outcome_at" = ${now}
    FROM labeled
    WHERE d."id" = labeled."id" AND labeled.outcome IS NOT NULL
    RETURNING d."id"
  `);
  return rowsOf(result).length;
}

// ── The report ────────────────────────────────────────────────────────────────

export interface JudgmentKindReport {
  kind: string;
  total: number;
  /** Answered, by judge (`jev`, `llm`). */
  answered: Record<string, number>;
  /** Failed, by `JUDGMENT_ERRORS` word (all judges together). */
  failed: Record<string, number>;
  /** Answered judgments with any answer near the middle: a yes/no between 0.35 and 0.65, a top option under 0.6. */
  unsure: number;
  p50Ms: number;
  p95Ms: number;
}

export interface RoutingStrategyReport {
  strategy: string;
  total: number;
  outcomes: Partial<Record<RoutingOutcome, number>>;
  /** Labeled but `other`, never counted. */
  labeled: number;
  /** `WRONG_OUTCOMES` over labeled; null when none was labeled. */
  wrongRate: number | null;
}

export interface JevReport {
  since: string;
  until: string;
  judgments: JudgmentKindReport[];
  routing: RoutingStrategyReport[];
}

const num = (v: unknown) => Number(v ?? 0) || 0;

export async function jevReport(
  db: Executor,
  options: { since: Date; until: Date; orgId?: string | null },
): Promise<JevReport> {
  const org = options.orgId ? sql`AND "org_id" = ${options.orgId}` : sql``;
  const judgments = rowsOf<{
    kind: string;
    judge: string;
    error: string | null;
    n: unknown;
    unsure: unknown;
  }>(
    await db.execute(sql`
      SELECT "kind", "judge", "error", count(*) AS n,
        count(*) FILTER (WHERE "error" IS NULL AND EXISTS (
          SELECT 1 FROM jsonb_each("answers") e
          WHERE (e.value->>'t' = 'noul' AND (e.value->>'p')::float BETWEEN 0.35 AND 0.65)
            OR (e.value->>'t' IN ('choice', 'score') AND (e.value->>'p')::float < 0.6)
        )) AS unsure
      FROM "jev_judgments"
      WHERE "created_at" >= ${options.since} AND "created_at" < ${options.until} ${org}
      GROUP BY 1, 2, 3
    `),
  );
  const latency = rowsOf<{ kind: string; p50: unknown; p95: unknown }>(
    await db.execute(sql`
      SELECT "kind", percentile_cont(0.5) WITHIN GROUP (ORDER BY "ms") AS p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY "ms") AS p95
      FROM "jev_judgments"
      WHERE "error" IS NULL AND "created_at" >= ${options.since} AND "created_at" < ${options.until} ${org}
      GROUP BY 1
    `),
  );
  const byKind = new Map<string, JudgmentKindReport>();
  for (const row of judgments) {
    const k = byKind.get(row.kind) ?? {
      kind: row.kind,
      total: 0,
      answered: {},
      failed: {},
      unsure: 0,
      p50Ms: 0,
      p95Ms: 0,
    };
    const n = num(row.n);
    k.total += n;
    if (row.error) k.failed[row.error] = (k.failed[row.error] ?? 0) + n;
    else k.answered[row.judge] = (k.answered[row.judge] ?? 0) + n;
    k.unsure += num(row.unsure);
    byKind.set(row.kind, k);
  }
  for (const row of latency) {
    const k = byKind.get(row.kind);
    if (!k) continue;
    k.p50Ms = Math.round(num(row.p50));
    k.p95Ms = Math.round(num(row.p95));
  }

  const routing = rowsOf<{ strategy: string; outcome: string | null; n: unknown }>(
    await db.execute(sql`
      SELECT "strategy", "outcome", count(*) AS n
      FROM "routing_decisions"
      WHERE "created_at" >= ${options.since} AND "created_at" < ${options.until} ${org}
      GROUP BY 1, 2
    `),
  );
  const byStrategy = new Map<string, RoutingStrategyReport>();
  for (const row of routing) {
    const s = byStrategy.get(row.strategy) ?? {
      strategy: row.strategy,
      total: 0,
      outcomes: {},
      labeled: 0,
      wrongRate: null,
    };
    const n = num(row.n);
    s.total += n;
    const outcome = (ROUTING_OUTCOMES as readonly string[]).includes(row.outcome ?? "")
      ? (row.outcome as RoutingOutcome)
      : null;
    if (outcome) {
      s.outcomes[outcome] = (s.outcomes[outcome] ?? 0) + n;
      if (outcome !== "other") s.labeled += n;
    }
    byStrategy.set(row.strategy, s);
  }
  for (const s of byStrategy.values()) {
    const wrong = WRONG_OUTCOMES.reduce((sum, o) => sum + (s.outcomes[o] ?? 0), 0);
    s.wrongRate = s.labeled > 0 ? wrong / s.labeled : null;
  }

  return {
    since: options.since.toISOString(),
    until: options.until.toISOString(),
    judgments: [...byKind.values()].sort((a, b) => b.total - a.total),
    routing: [...byStrategy.values()].sort((a, b) => b.total - a.total),
  };
}

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "-");
const counts = (r: Record<string, number | undefined>) =>
  Object.entries(r)
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([k, n]) => `${k} ${n}`)
    .join(", ") || "-";

/** The report as plain text tables, for `bun run report:jev`. */
export function jevTable(report: JevReport) {
  const lines = [`Jev ${report.since.slice(0, 10)} → ${report.until.slice(0, 10)}`, "", "Judgments"];
  lines.push(["kind", "total", "answered", "failed", "unsure", "p50", "p95"].join("\t"));
  for (const k of report.judgments) {
    const answered = Object.values(k.answered).reduce((a, b) => a + b, 0);
    lines.push(
      [
        k.kind,
        k.total,
        counts(k.answered),
        counts(k.failed),
        pct(k.unsure, answered),
        `${k.p50Ms}ms`,
        `${k.p95Ms}ms`,
      ].join("\t"),
    );
  }
  lines.push("", "Routing");
  lines.push(["strategy", "total", "labeled", "wrong", "outcomes"].join("\t"));
  for (const s of report.routing) {
    const wrong = s.wrongRate === null ? "-" : `${Math.round(s.wrongRate * 100)}%`;
    lines.push([s.strategy, s.total, s.labeled, wrong, counts(s.outcomes)].join("\t"));
  }
  return lines.join("\n");
}
