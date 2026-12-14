import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, real, text, timestamp, uuid } from "../sqlite-core";
import { organizations } from "./tenancy";

/** One question's answer as kept: numbers and a listed option, never text (docs/adr/doug-0135-jev-outcomes.md). */
export interface JudgmentAnswerRow {
  /** The question's type: `noul`, `choice`, `score` or `box`. */
  t: string;
  /** `noul`: the probability; `choice` and `score`: the top option's probability. */
  p?: number;
  /** `choice`: the option picked (an id of the caller's fixed set). */
  c?: string;
  /** `score`: the expected level. */
  s?: number;
  /** What the question was about, when the caller said (`JudgeRequest.keys`): an id, or a word of a list in the code. */
  k?: string;
}

/**
 * Every judgment the judge was asked (docs/adr/doug-0135-jev-outcomes.md): which kind, which judge answered or why it
 * failed, how long it took and the answers as numbers. No message text, no question text: what decides is kept, not
 * what was read. Kept 30 days (`purgeJudgments`). Created by the SQLite baseline (`packages/db/src/client.ts`).
 */
export const jevJudgments = pgTable(
  "jev_judgments",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The judgment's stable name (`JudgeRequest.kind`). */
    kind: text().notNull(),
    /** Who was asked: `jev` or `llm`. */
    judge: text().notNull(),
    /** Null when it answered; else a word of `JUDGMENT_ERRORS`. */
    error: text(),
    ms: integer().notNull(),
    answers: jsonb().$type<Record<string, JudgmentAnswerRow>>().notNull().default({}),
    agentId: uuid(),
    runId: uuid(),
    /** The message the judgment decided on (`JudgeRequest.subject`), when it decided on one. */
    subjectId: uuid(),
    /**
     * What later turned out true, per question id (docs/adr/doug-0135-jev-outcomes.md, addendum 2026-12-04): for a yes/no,
     * whether its `true` criterion held. Null until labeled (`labelJudgmentTruths`).
     */
    truth: jsonb().$type<Record<string, boolean>>(),
    truthAt: timestamp({ withTimezone: true }),
    /** Keys seen used after the judgment (`noteJudgmentEvidence`): the tool groups a run used. */
    evidence: text().array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.createdAt), index().on(t.orgId, t.kind, t.createdAt)],
);

/**
 * The bars Jev's judgments are read at, tuned from what turned out true (docs/adr/doug-0135-jev-outcomes.md, addendum
 * 2026-12-04): one row per judgment kind, for the whole installation (Jev's questions are the server's own, ADR 0073).
 * A kind with no row is read at the code's bar. Created by the SQLite baseline.
 */
export const jevThresholds = pgTable("jev_thresholds", {
  kind: text().primaryKey(),
  /** The yes/no bar: the condition is read as true at this probability or more. */
  bar: real().notNull(),
  /** The code's bar when it was tuned, so a change in the code resets the tuning. */
  codeBar: real().notNull(),
  /** What the labels suggested, which `bar` moves toward a step at a time. */
  suggested: real().notNull(),
  /** Labeled judgments the suggestion came from. */
  labeled: integer().notNull(),
  tunedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
