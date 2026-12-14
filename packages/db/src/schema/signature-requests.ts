import { index, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/** Where a signature goes on a PDF's page: fractions of the page as seen, from its top-left corner. */
export interface SignatureSpot {
  page?: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * An agent's request that a person draw their signature on a file (`request_signature`,
 * docs/adr/doug-0171-draw-to-sign.md): the card in the conversation, the run that waits on it, the file and where the
 * signature goes. `state`: `waiting` until the person signs (`signed`, with the signed copy in `signed_file_id`) or
 * says no (`declined`), or until `expires_at` (`expired`). The drawing itself is never kept here: it lives only in the
 * signed copy. Created by `EXTRA_COLUMNS` (`packages/db/src/client.ts`), not by a numbered migration.
 */
export const signatureRequests = pgTable(
  "signature_requests",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    runId: uuid().notNull(),
    channelId: uuid().notNull(),
    threadId: uuid(),
    /** The card's message. */
    messageId: uuid(),
    /** Who signs: the person behind the run. */
    requestedForUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** The file to sign: an uploaded PDF (`pdf`) or a live document (`document`). */
    fileId: uuid().notNull(),
    fileKind: text().notNull(),
    fileTitle: text().notNull(),
    /** A PDF's page and box (`SignatureSpot`); a document's block the signature goes after (`at`, none: the end). */
    spot: jsonb().$type<SignatureSpot | null>(),
    at: text(),
    why: text().notNull(),
    /** What the agent does once it is signed, in its own words: what a new run reads when the old one ended. */
    nextStep: text().notNull(),
    state: text().notNull().default("waiting"),
    signedFileId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId, t.state), index().on(t.runId)],
);
