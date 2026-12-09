import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { sessions, users } from "./auth";
import { organizations } from "./tenancy";

/**
 * Devices that receive push notifications (ADR 0035, ADR 0071). Per person, not per organization: one
 * device hears every organization its person belongs to (the payload carries `orgId`). A token belongs
 * to one person at a time: registering it again moves it to whoever is signed in. Tokens the push
 * service reports as gone are deleted.
 *
 * Android phones carry their FCM registration token (ADR 0152), iPhones their APNs device token with the app
 * it belongs to (ADR 0178). Browsers
 * (`web`) carry their Web Push subscription: the endpoint in `token` and its keys in `webKeys`, and belong
 * to the session that turned them on (`sessionId`).
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** An Android phone's FCM token, an iPhone's APNs device token (hex), or a browser's endpoint. */
    token: text().notNull().unique(),
    /** `ios | android | web`, validated in code. */
    platform: text().$type<"ios" | "android" | "web">().notNull(),
    /** A browser's subscription keys pushes are encrypted to (RFC 8291): `p256dh` and `auth`, base64url. */
    webKeys: jsonb().$type<{ p256dh: string; auth: string }>(),
    /**
     * A browser's session (ADR 0071): it hears pushes only while that session lasts, and goes with it
     * (signing out, everywhere too). Phones have none.
     */
    sessionId: text().references(() => sessions.id, { onDelete: "cascade" }),
    /** An iPhone's app: its bundle id, the APNs topic its pushes go to (ADR 0178). Null: the sender's first app. */
    appId: text(),
    /** An iPhone development build, whose token is the APNs sandbox's. */
    apnsSandbox: boolean().notNull().default(false),
    /** The device's language (`pt-BR`, `en`…): picks the push text. */
    locale: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Last time the device registered it (each launch, each page load). */
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId), index().on(t.sessionId)],
);

/**
 * This installation's own push identity (ADR 0071, ADR 0152): one row, made on first use. Not a tenant's, so
 * no `org_id`. The Web Push (VAPID, RFC 8292) key pair the server made for itself, the private part
 * sealed with the installation's key (`AGENTES_SECRET`); and, when its Android pushes go through the push
 * relay, the credentials the relay gave it (the secret sealed the same way).
 */
export const instancePush = pgTable(
  "instance_push",
  {
    id: integer().primaryKey().default(1),
    /** VAPID public key: an uncompressed P-256 point, base64url (what browsers get as `applicationServerKey`). */
    vapidPublicKey: text(),
    /** VAPID private key (JWK `d`), sealed. */
    vapidPrivateKey: text(),
    /** The push relay these credentials are for (`PUSH_RELAY_URL`): another one means registering again. */
    relayUrl: text(),
    /** This installation's id at the push relay. */
    relayInstanceId: text(),
    /** Its secret at the push relay, sealed. */
    relaySecret: text(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_push_one_row", sql`${t.id} = 1`)],
);

/**
 * The installations that send their Android pushes through this server's push relay (ADR 0152,
 * `PUSH_RELAY_SERVE`). They register on their own, with no account: an id and a secret, of which only
 * the SHA-256 is kept. Not a tenant's, so no `org_id`. No message is stored: only how many went.
 */
export const pushRelayInstances = pgTable("push_relay_instances", {
  id: uuid()
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7()),
  /** SHA-256 (hex) of the installation's secret. */
  secretHash: text().notNull().unique(),
  /** Messages it sent through the relay. */
  sent: integer().notNull().default(0),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Last time it called the relay (moved at most once a minute). */
  lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Set by the relay's operator: its requests are refused (`blocked`) from then on. */
  blockedAt: timestamp({ withTimezone: true }),
});

/**
 * Live Activities on iPhones (docs/adr/doug-0021-lock-screen.md, addendum 2026-12-04): one per person and workspace,
 * showing their own work there from `since` (every run their messages started, the one that matters most in front).
 * The app starts it when the person sends work to an agent and registers its push token; while the app is closed the
 * server updates it from the runs and ends it, straight through APNs (only with the server's own key). `state` is what
 * it was last sent, so only a change goes. Created by the SQLite baseline, outside the numbered migrations.
 */
export const liveActivities = pgTable(
  "live_activities",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Before the addendum of 2026-12-04, the one run it followed; null on the rows made since. */
    runId: uuid(),
    agentId: uuid(),
    /** Where it follows the person's work from: their runs started since (null on the older rows: `createdAt`). */
    since: timestamp({ withTimezone: true }),
    /**
     * Until when the app shows it itself (it is open and updates it): nothing is pushed but its end meanwhile. The app
     * says it again while it stays open, and null once it goes to the background.
     */
    presentUntil: timestamp({ withTimezone: true }),
    /** The activity's own push token (hex), unique: an activity is one row. */
    token: text().notNull().unique(),
    /** The app's bundle id (its APNs topic is `<appId>.push-type.liveactivity`). Null: the sender's first app. */
    appId: text(),
    apnsSandbox: boolean().notNull().default(false),
    /** The phone's language: the words on the activity. */
    locale: text().notNull(),
    /** The content state last sent (null: none sent yet beyond the app's own start). */
    state: jsonb().$type<Record<string, unknown>>(),
    sentAt: timestamp({ withTimezone: true }),
    /** Ended (the run ended, the activity went away, or it ran too long): never sent again. */
    endedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.runId), index("live_activities_open_idx").on(t.createdAt).where(sql`${t.endedAt} is null`)],
);
