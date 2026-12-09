import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp } from "../sqlite-core";

/**
 * The key that opens this installation's sealed house texts, as DougBot's wallet relay last handed it
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md, addendum 2026-12-05): one row, sealed with the
 * installation's key, so a restart with the relay out of reach keeps the Doug team; dropped when the relay turns the
 * installation away. Not a tenant's, so no `org_id`. Created by the SQLite baseline (`packages/db/src/client.ts`), not by
 * a numbered migration.
 */
export const instanceHouseKey = pgTable(
  "instance_house_key",
  {
    id: integer().primaryKey().default(1),
    /** The key, sealed (the envelope of `sealSecret`, as JSON). */
    secret: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_house_key_one_row", sql`${t.id} = 1`)],
);
