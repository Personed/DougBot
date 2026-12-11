/**
 * What became of an email. A send is an outbox job (`email.send`), so whoever queues one doesn't know whether it went:
 * it is read from the job, and the person who sent an invitation or let someone in is told when it didn't (a mail
 * server that refuses the sign-in or can't be reached), instead of "sent". The agent that did it reads the same.
 */
import { and, type Database, eq, gt, inArray, isNull, schema, sql } from "@talos/db";
import { retryDelayMs } from "../outbox";

const { organizationInvitations, outbox } = schema;

/**
 * `sending`: no answer yet. `sent`: the mail server took it. `retrying`: an attempt failed and another comes.
 * `failed`: it won't go.
 */
export type EmailDelivery = "sending" | "sent" | "retrying" | "failed";

/** One per sending (ADR 0090): the link stays the same when sent again, its expiry doesn't. */
export const invitationEmailKey = (invitationId: string, expiresAt: Date) =>
  `invite:${invitationId}:${expiresAt.getTime()}`;

/** An email someone queued: whom it is for, and its idempotency key (`queueEmail`). */
export interface QueuedEmail {
  to: string;
  key: string;
}

/** The send jobs of these emails, by key. */
async function emailJobs(db: Database, orgId: string, keys: readonly string[]) {
  if (keys.length === 0) return new Map<string, EmailJob>();
  const jobs = await db
    .select({
      key: outbox.dedupeKey,
      status: outbox.status,
      lastError: outbox.lastError,
      attempts: outbox.attempts,
      maxAttempts: outbox.maxAttempts,
      nextAttemptAt: outbox.nextAttemptAt,
    })
    .from(outbox)
    .where(
      and(
        eq(outbox.orgId, orgId),
        inArray(
          outbox.dedupeKey,
          keys.map((k) => `email:${k}`),
        ),
      ),
    );
  return new Map(jobs.map((job) => [(job.key ?? "").slice("email:".length), job] as const));
}

type EmailJob = {
  key: string | null;
  status: string;
  lastError: string | null;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
};

const deliveryOf = (job: EmailJob): EmailDelivery =>
  job.status === "done" ? "sent" : job.status === "failed" ? "failed" : job.lastError ? "retrying" : "sending";

/** What the server still does by itself for an email being tried again: how many tries, over about how long. */
export interface Retries {
  triesLeft: number;
  minutesLeft: number;
}

function retriesOf(job: EmailJob, now: Date): Retries {
  const running = job.status !== "pending";
  let ms = running ? 0 : Math.max(0, job.nextAttemptAt.getTime() - now.getTime());
  for (let attempt = job.attempts + 1; attempt < job.maxAttempts; attempt++) ms += retryDelayMs(attempt);
  return {
    triesLeft: Math.max(1, job.maxAttempts - job.attempts + (running ? 1 : 0)),
    minutesLeft: Math.max(1, Math.ceil(ms / 60_000)),
  };
}

/** What the server still does about an email it is trying again, as an agent is told. */
export const stillTrying = (r: Retries) =>
  `the server is trying again by itself (up to ${r.triesLeft} more ${r.triesLeft === 1 ? "try" : "tries"} over about ${r.minutesLeft} min), so it may still arrive with nobody doing anything`;

/** The most tries and the longest wait among several emails being tried again. */
export const longestRetry = (all: readonly Retries[]): Retries => ({
  triesLeft: Math.max(1, ...all.map((r) => r.triesLeft)),
  minutesLeft: Math.max(1, ...all.map((r) => r.minutesLeft)),
});

/** The delivery of each queued email, by its key; one with no job is left out. */
export async function emailDeliveries(
  db: Database,
  orgId: string,
  keys: readonly string[],
): Promise<Map<string, EmailDelivery>> {
  const jobs = await emailJobs(db, orgId, keys);
  return new Map([...jobs].map(([key, job]) => [key, deliveryOf(job)] as const));
}

/** How long a request waits for its emails' first answer before it says they are still on their way. */
const SETTLE_MS = 8000;

export interface SettleOptions {
  timeoutMs?: number;
  pollMs?: number;
}

/** `emailDeliveries` once every email has had its first answer, or after `timeoutMs`. */
export async function settledEmailDeliveries(
  db: Database,
  orgId: string,
  keys: readonly string[],
  options: SettleOptions = {},
): Promise<Map<string, EmailDelivery>> {
  const deadline = Date.now() + (options.timeoutMs ?? SETTLE_MS);
  for (;;) {
    const states = await emailDeliveries(db, orgId, keys);
    if (![...states.values()].includes("sending") || Date.now() >= deadline) return states;
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 200));
  }
}

type Sent = { id: string; expiresAt: Date };

const byInvitation = async (
  invitations: readonly Sent[],
  read: (keys: string[]) => Promise<Map<string, EmailDelivery>>,
) => {
  const ids = new Map(invitations.map((i) => [invitationEmailKey(i.id, i.expiresAt), i.id]));
  const states = await read([...ids.keys()]);
  return new Map([...states].map(([key, delivery]) => [ids.get(key) as string, delivery]));
};

/** The delivery of each invitation's latest sending, by id; one with no email queued is left out. */
export const invitationDeliveries = (db: Database, orgId: string, invitations: readonly Sent[]) =>
  byInvitation(invitations, (keys) => emailDeliveries(db, orgId, keys));

/** `invitationDeliveries` once every email has had its first answer. */
export const settledInvitationDeliveries = (
  db: Database,
  orgId: string,
  invitations: readonly Sent[],
  options: SettleOptions = {},
) => byInvitation(invitations, (keys) => settledEmailDeliveries(db, orgId, keys, options));

/**
 * A pending invitation whose latest email the mail server didn't take, so nothing has reached its address. `retrying`:
 * the server tries again by itself; `failed`: it won't.
 */
export type LostInvitation = { email: string } & (({ state: "retrying" } & Retries) | { state: "failed" });

/** These addresses' lost invitations; without addresses, every one of the workspace's still open. */
export async function lostInvitations(
  db: Database,
  orgId: string,
  emails?: readonly string[],
  now = new Date(),
): Promise<LostInvitation[]> {
  if (emails && emails.length === 0) return [];
  const rows = await db
    .select({
      id: organizationInvitations.id,
      email: organizationInvitations.email,
      expiresAt: organizationInvitations.expiresAt,
    })
    .from(organizationInvitations)
    .where(
      and(
        eq(organizationInvitations.orgId, orgId),
        emails
          ? inArray(
              sql`lower(${organizationInvitations.email})`,
              emails.map((e) => e.toLowerCase()),
            )
          : gt(organizationInvitations.expiresAt, now),
        isNull(organizationInvitations.acceptedAt),
      ),
    );
  const keys = rows.map((r) => invitationEmailKey(r.id, r.expiresAt));
  const jobs = await emailJobs(db, orgId, keys);
  return rows.flatMap((r): LostInvitation[] => {
    const job = jobs.get(invitationEmailKey(r.id, r.expiresAt));
    if (!job) return [];
    const state = deliveryOf(job);
    if (state === "failed") return [{ email: r.email, state }];
    return state === "retrying" ? [{ email: r.email, state, ...retriesOf(job, now) }] : [];
  });
}

/** How a server's emails go, for whoever must say what became of one: whether any goes out, and how to hurry it. */
export interface MailOut {
  delivers: boolean;
  /** Wakes the workers, where this process has them. */
  wake?: () => void;
  /** How long to wait for the first answer (`SETTLE_MS`). */
  waitMs?: number;
}

/**
 * What a change's emails did not do, as the words of its card and receipt: `mail` says the worst of it (`failed`,
 * `none` on a server that sends no email, `sending` with no answer yet), and `mail_failed`, `mail_none` or
 * `mail_sending` whom it is for. Of `mail_failed`, `mail_retrying` the ones the server tries again by itself, with
 * the `mail_tries` left over about `mail_minutes`. Empty when the mail server took them all.
 */
export async function mailWords(
  db: Database,
  orgId: string,
  mail: MailOut,
  emails: readonly QueuedEmail[],
): Promise<Record<string, string>> {
  if (emails.length === 0) return {};
  let states = new Map<string, EmailDelivery>();
  if (mail.delivers) {
    mail.wake?.();
    states = await settledEmailDeliveries(
      db,
      orgId,
      emails.map((e) => e.key),
      mail.waitMs === undefined ? {} : { timeoutMs: mail.waitMs },
    );
  }
  const gaps = { failed: [] as string[], none: [] as string[], sending: [] as string[] };
  for (const email of emails) {
    const state = states.get(email.key);
    if (!mail.delivers) gaps.none.push(email.to);
    else if (state === "failed" || state === "retrying") gaps.failed.push(email.to);
    else if (state === "sending") gaps.sending.push(email.to);
  }
  const said = (["failed", "none", "sending"] as const).filter((gap) => gaps[gap].length > 0);
  if (said.length === 0) return {};
  const retrying = emails.filter((e) => states.get(e.key) === "retrying");
  const jobs = await emailJobs(
    db,
    orgId,
    retrying.map((e) => e.key),
  );
  const now = new Date();
  const retry = longestRetry([...jobs.values()].map((job) => retriesOf(job, now)));
  return {
    mail: said[0] as string,
    ...Object.fromEntries(said.map((gap) => [`mail_${gap}`, gaps[gap].join(", ")])),
    ...(retrying.length > 0
      ? {
          mail_retrying: retrying.map((e) => e.to).join(", "),
          mail_tries: String(retry.triesLeft),
          mail_minutes: String(retry.minutesLeft),
        }
      : {}),
  };
}
