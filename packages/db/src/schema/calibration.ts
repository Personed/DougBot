import { index, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { users } from "./auth";
import { machines } from "./machines";
import { organizations } from "./tenancy";

/** The limits on a computer's runner a level sets (docs/adr/doug-0076-computer-calibration.md). */
export interface CalibrationLimitsColumn {
  maxConcurrentTasks: number;
  brainMaxProcesses: number;
}

/**
 * One measurement of a connected computer (docs/adr/doug-0076-computer-calibration.md): who asked, the kind of work
 * it recommends for, the measuring scripts' recommendation as they wrote it, the level recommended for that work, and
 * the level applied there with the runner's limits before it (what "Desfazer" puts back). The latest row of a
 * computer is its profile. Created by the SQLite baseline, outside the numbered migrations.
 */
export const machineCalibrations = pgTable(
  "machine_calibrations",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    machineId: uuid()
      .notNull()
      .references(() => machines.id, { onDelete: "cascade" }),
    /** `running`, `done`, `failed`, `canceled`, `unsupported` (`CALIBRATION_STATES`). */
    status: text().notNull().default("running"),
    area: text().notNull(),
    mode: text().notNull(),
    /** Why it failed, as a word of `CALIBRATION_CAUSES`, and the computer's own last line. */
    cause: text(),
    error: text(),
    recommendation: jsonb().$type<Record<string, unknown>>(),
    recommendedLevel: text(),
    appliedLevel: text(),
    appliedLimits: jsonb().$type<CalibrationLimitsColumn>(),
    /** The runner's limits before any level was applied there: carried from row to row until undone. */
    previousLimits: jsonb().$type<CalibrationLimitsColumn>(),
    appliedAt: timestamp({ withTimezone: true }),
    requestedBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("machine_calibrations_machine").on(t.machineId, t.createdAt)],
);
