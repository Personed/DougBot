import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { users } from "./auth";

/**
 * Jev's courtesy week through DougBot (docs/adr/doug-0105-jev-courtesy-relay.md). On the server that runs the relay
 * (`JEV_RELAY_SERVE`, dougbot.app): one trial per DougBot account, its dates fixed when it starts, and the secret of
 * the one installation using it now. On every other server: the trial this installation got. None of these is a
 * tenant's, so no `org_id`. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */

/** A DougBot account's one courtesy week of Jev, kept after it ends so it never starts again. */
export const jevRelayTrials = pgTable("jev_relay_trials", {
  id: uuid()
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7()),
  /** The account it belongs to. Set null when that account is deleted; the address still holds it. */
  userId: text()
    .unique()
    .references(() => users.id, { onDelete: "set null" }),
  /** The account's confirmed address, lowercased: a new account with the same address gets no second week. */
  email: text().notNull().unique(),
  /** SHA-256 (hex) of the secret of the installation using it now; null until one redeems its ticket. */
  secretHash: text().unique(),
  /** That installation's origin, as its owner saw it on the consent page. */
  origin: text(),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  endsAt: timestamp({ withTimezone: true }).notNull(),
  /** Jev calls relayed for it. */
  calls: integer().notNull().default(0),
  /** Last time its installation called (moved at most once a minute). */
  lastSeenAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Set by the relay's operator: its calls are refused (`blocked`) from then on. */
  blockedAt: timestamp({ withTimezone: true }),
});

/** This installation's courtesy week at the Jev relay it uses (`JEV_RELAY_URL`): one row, made when the owner starts it. */
export const instanceJevTrial = pgTable(
  "instance_jev_trial",
  {
    id: integer().primaryKey().default(1),
    /** The relay it is for: another one reads as no trial. */
    relayUrl: text().notNull(),
    /** `<trialId>.<secret>`, sealed with the installation's key. */
    token: text().notNull(),
    /** The DougBot account it is tied to, shown to the owner. */
    email: text().notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    updatedBy: text().references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_jev_trial_one_row", sql`${t.id} = 1`)],
);
