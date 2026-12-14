import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * An image or video a person or an agent generated through the Zim Mídia service (ADR doug-0011). The id is the
 * service's own; the wallet and the provider live there, this row keeps who asked, where the result goes and the
 * Drive file it became. Created by the SQLite baseline, outside the numbered migrations.
 */
export const mediaGenerations = pgTable(
  "media_generations",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text().$type<"image" | "video">().notNull(),
    model: text().notNull(),
    prompt: text().notNull(),
    options: jsonb()
      .$type<{ quality: string; aspect: string; seconds: number; audio: boolean }>()
      .notNull()
      .default({} as never),
    credits: integer().notNull(),
    /** `running`, `succeeded` (the file is in the Drive), `failed` (the credits went back). */
    status: text().$type<"running" | "succeeded" | "failed">().notNull().default("running"),
    error: text(),
    /** Who asked: a person, or an agent (then also its run and where it was talking). */
    userId: text().references(() => users.id, { onDelete: "set null" }),
    agentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    runId: uuid(),
    channelId: uuid(),
    threadId: uuid(),
    artifactId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("media_generations_org").on(t.orgId, t.createdAt),
    index("media_generations_agent").on(t.agentId, t.createdAt),
    index("media_generations_artifact").on(t.artifactId),
  ],
);

/**
 * A picture made for an agent's face (docs/adr/doug-0167-animated-agent-pictures.md): a portrait from words (`portrait`,
 * Muse Images 1.0) or the photo animated in one state (`mood`), paid from the workspace's wallet. The id is the service's
 * generation id. The finished file sits beside the agent's photo (`file`, `{hash}.webp` or `{hash}.gif`), never in the
 * Drive. Created by `EXTRA_COLUMNS`, outside the numbered migrations.
 */
export const agentPictures = pgTable(
  "agent_pictures",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    userId: text().references(() => users.id, { onDelete: "set null" }),
    kind: text().$type<"portrait" | "mood">().notNull(),
    /** A mood's state: `idle`, `working`, `waiting` or `sleeping`. */
    mood: text(),
    /** What the model was asked: a portrait's look and the agent's name and role, or a mood's motion. */
    prompt: text().notNull(),
    /** A portrait's look: `realistic`, `animated`, `bot` or `pixel`. */
    style: text(),
    model: text().notNull(),
    credits: integer().notNull(),
    status: text().$type<"running" | "succeeded" | "failed">().notNull().default("running"),
    error: text(),
    /** The photo a mood animates: one finished after the photo changed is kept off the agent. */
    sourcePhoto: text(),
    /** How the loop closes: the model ends on the first frame (`frames`) or the GIF plays back (`bounce`). */
    loop: text().$type<"frames" | "bounce">(),
    /** The finished file's name beside the agent's photo. */
    file: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("agent_pictures_agent").on(t.agentId, t.createdAt), index("agent_pictures_org").on(t.orgId)],
);

/**
 * The last media catalog the service answered (docs/adr/doug-0168-media-catalog-in-the-cloud.md): one row for the
 * whole installation, read when the service or the relay doesn't answer, so the models, their ways in and their
 * prices stay. Not a tenant's, so no `org_id`. Created by `EXTRA_COLUMNS`.
 */
export const instanceMediaCatalog = pgTable(
  "instance_media_catalog",
  {
    id: integer().primaryKey().default(1),
    /** The catalog as the service sent it (`GET /v1/catalog?v=2`). */
    catalog: jsonb().notNull(),
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_media_catalog_one_row", sql`${t.id} = 1`)],
);
