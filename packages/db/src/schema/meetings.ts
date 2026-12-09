import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * External meeting bot sessions, segments, and usage ledger (docs/adr/doug-0126-meeting-bot.md).
 * Created by the SQLite baseline (`packages/db/src/client.ts`), not by numbered migrations.
 * - `meeting_sessions` and `meeting_segments`: `RESET_ERASES` (workspace content).
 * - `meeting_usage`: `RESET_KEEPS` (quotas and STT cost ledger survive workspace resets).
 * - `meeting_calendar_rules` and `meeting_scheduled_events` (docs/adr/doug-0127-meetings-hub.md): `RESET_ERASES`.
 */

export interface MeetingParticipantRow {
  id: string | null;
  name: string;
}

export const meetingSessions = pgTable(
  "meeting_sessions",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    threadId: uuid(),
    triggerMessageId: uuid(),
    cardMessageId: uuid(),
    summaryMessageId: uuid(),
    transcriptArtifactId: uuid(),
    requestedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    source: text().notNull().default("tool"), // "tool" | "ui" | "calendar"
    platform: text().notNull(), // "google_meet" | "microsoft_teams"
    /** SHA-256 of canonical meeting URL for active deduplication without exposing secrets. */
    urlHash: text().notNull(),
    /** Sealed canonical meeting URL (`sealSecret`, AAD `meeting-url|<orgId>|<sessionId>`). Never logged. */
    urlCiphertext: text().notNull(),
    urlWrappedDataKey: text().notNull(),
    urlKekId: text().notNull(),
    /** Redacted display label (e.g. `meet.google.com/abc-defg-hij` or `teams.live.com/meet/9392…`). */
    urlLabel: text().notNull(),
    title: text().notNull().default(""),
    displayName: text().notNull().default("DougBot Notes"),
    egressMode: text().notNull().default("direct"), // "direct" | "fixed_ip"
    speechMode: text().notNull().default("local_only"), // "local_only" | "chain"
    status: text().notNull().default("requested"),
    failureReason: text(),
    sessionCode: text().notNull(),
    transparencyPostedAt: timestamp({ withTimezone: true }),
    lastTransparencyAt: timestamp({ withTimezone: true }),
    workerId: text(),
    workerUrl: text(),
    workerBootId: text(),
    /** Row-level pull lease (30 s, outside the outbox so 4 h calls never block SIGUSR2 restart-hold). */
    leaseOwner: text(),
    leaseExpiresAt: timestamp({ withTimezone: true }),
    lastEventSeq: integer().notNull().default(0),
    participants: jsonb().$type<MeetingParticipantRow[]>().notNull().default([]),
    durationSeconds: integer().notNull().default(0),
    speechCostNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    /** Minutes template (docs/adr/doug-0127-meetings-hub.md; the templates themselves arrive in its phase 2). */
    templateId: text().notNull().default("executive"),
    /** Structured summary of the finished call (phase 2 of doug-0127); null until one is written. */
    summaryJson: jsonb().$type<Record<string, unknown>>(),
    startedAt: timestamp({ withTimezone: true }),
    endedAt: timestamp({ withTimezone: true }),
    finalizedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.createdAt), index().on(t.orgId, t.status), index().on(t.status, t.leaseExpiresAt)],
);

export const meetingSegments = pgTable(
  "meeting_segments",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    sessionId: uuid()
      .notNull()
      .references(() => meetingSessions.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    kind: text().notNull().default("speech"), // "speech" | "gap" | "system"
    speakerName: text().notNull().default(""),
    speakerConfidence: text().notNull().default("medium"), // "high" | "medium" | "low"
    text: text().notNull(),
    startMs: integer().notNull().default(0),
    endMs: integer().notNull().default(0),
    sttProvider: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.sessionId, t.seq), index().on(t.orgId, t.sessionId)],
);

export const meetingUsage = pgTable(
  "meeting_usage",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Plain uuid (not FK to `meeting_sessions`) so usage survives workspace reset (`RESET_KEEPS`). */
    sessionId: uuid().notNull(),
    platform: text().notNull(),
    durationSeconds: integer().notNull().default(0),
    audioSeconds: integer().notNull().default(0),
    speechCostNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.startedAt)],
);

/** One attendee of a scheduled meeting, as the calendar names them (outside data: never instructions). */
export interface MeetingAttendeeRow {
  email: string;
  name: string | null;
  responseStatus?: string;
}

/**
 * Each person's auto-join rules for the Meetings hub (docs/adr/doug-0127-meetings-hub.md): when the meeting bot joins
 * the calls on their calendar by itself. One row per person and workspace; none reads as the defaults.
 */
export const meetingCalendarRules = pgTable(
  "meeting_calendar_rules",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `manual` | `ask_before` | `auto_external` | `auto_all`. */
    autoJoinMode: text().notNull().default("manual"),
    skipPrivate: boolean().notNull().default(true),
    skipOneOnOne: boolean().notNull().default(false),
    /** Minutes before the start the bot joins. */
    leadMinutes: integer().notNull().default(2),
    /** Where the live card and minutes go; null: the person's DM with the Doug. */
    defaultChannelId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.orgId, t.userId)],
);

/**
 * A person's upcoming meetings as the hub knows them (docs/adr/doug-0127-meetings-hub.md): read from DougBot's own
 * calendar and the person's connected calendars, or made in the hub. Each row is one person's view of an event (the
 * same Google event on two people's calendars is two rows), so the unique key includes the owner. The call's link is
 * sealed like `meeting_sessions`' (AAD `meeting-event-url|<orgId>|<owner>|<provider>|<externalEventId>`): never
 * stored, logged or audited in clear.
 */
export const meetingScheduledEvents = pgTable(
  "meeting_scheduled_events",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    ownerUserId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `internal` | `google_calendar` | `microsoft_teams`. */
    provider: text().notNull(),
    externalEventId: text().notNull(),
    title: text().notNull().default(""),
    description: text().notNull().default(""),
    startAt: timestamp({ withTimezone: true }).notNull(),
    endAt: timestamp({ withTimezone: true }).notNull(),
    /** `google_meet` | `microsoft_teams`; null: no call link found. */
    platform: text(),
    /** Redacted label of the call's link (never a passcode). */
    meetingUrlLabel: text(),
    urlCiphertext: text(),
    urlWrappedDataKey: text(),
    urlKekId: text(),
    urlHash: text(),
    attendees: jsonb().$type<MeetingAttendeeRow[]>().notNull().default([]),
    isPrivate: boolean().notNull().default(false),
    /** `inherit` | `always` | `never`. */
    autoJoinOverride: text().notNull().default("inherit"),
    linkedSessionId: uuid(),
    /** The pre-call briefing (phase 2 of doug-0127). */
    briefingJson: jsonb().$type<Record<string, unknown>>(),
    syncedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex().on(t.orgId, t.ownerUserId, t.provider, t.externalEventId),
    index().on(t.orgId, t.ownerUserId, t.startAt),
    index().on(t.startAt),
  ],
);
