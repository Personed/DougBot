import { type BlobStore, type MailAdapters, type PubSub, type RateLimiter, verifyAgentMail } from "@talos/adapters";
import { and, type Database, eq, gt, inArray, isNotNull, isNull, lt, lte, or, schema, sql } from "@talos/db";
import { randomToken, safeEqual, sha256 } from "../crypto";
import { ConflictError, ForbiddenError, isUniqueViolation, NotFoundError, ValidationError } from "../errors";
import {
  agentMailAddressTaken,
  agentMailAgentPart,
  agentMailNameFrom,
  agentMailPartTaken,
  withMailNameLock,
} from "./agent-mailbox";

const {
  agentMailRelayInstallations: installations,
  agentMailRelayWorkspaces: relayWorkspaces,
  agentMailRelayAddresses: relayAddresses,
  agentMailRelayInbox: relayInbox,
} = schema;

/**
 * DougBot's mail relay, the relay's side (docs/adr/doug-0134-agent-mailbox.md, addendum 2026-12-11), on the server
 * that has a mail domain and Worker of its own and runs the relay (`AGENT_MAIL_RELAY_SERVE`, dougbot.app). A
 * self-hosted installation without a domain registers here on its own (no account), reserves a workspace part for each
 * of its workspaces and the addresses under it, takes the mail the Worker handed over for them from a queue, and sends
 * its agents' replies through this server's email sender. Every name is checked against this server's own workspaces
 * and mailboxes and every other installation's, under the same lock (`withMailNameLock`), so no two ever share one. An
 * installation only ever reads, sends as or lets go what it holds.
 */

export type AgentMailRelayInstallation = typeof installations.$inferSelect;

export const AGENT_MAIL_RELAY_LIMITS = {
  /** Registrations per source address per hour (an installation registers once). */
  registerPerIp: { limit: 20, windowMs: 3600_000 },
  /** Any request per installation per minute (a poll every few seconds, with room). */
  perMinute: { limit: 600, windowMs: 60_000 },
  /** Messages an installation sends per minute and per day, and per address per day. */
  sendPerMinute: { limit: 30, windowMs: 60_000 },
  sendPerDay: { limit: 300, windowMs: 24 * 3600_000 },
  sendPerAddressPerDay: { limit: 25, windowMs: 24 * 3600_000 },
  /** Addresses an installation holds at once. */
  addresses: 200,
  /** Workspace parts an installation holds at once: a new registration can't squat the names everyone shares. */
  workspaces: 20,
  /** Messages and bytes waiting for an installation: past either, the Worker keeps the message and tries later. */
  pendingMessages: 500,
  pendingBytes: 250 * 1024 * 1024,
  /** How long a message waits for its installation before it is dropped. */
  keepMs: 7 * 24 * 3600_000,
  /** Recipients of one message, `to`, `cc` and `bcc` together. */
  recipients: 20,
  /** One message's text, page and attachments together. */
  sendBytes: 25 * 1024 * 1024,
  /** One send's request: the message with its attachments in base64 (4/3 of their bytes) and the fields around it. */
  sendRequestBytes: Math.ceil((25 * 1024 * 1024 * 4) / 3) + 1024 * 1024,
  /** Any other request's body (a reconcile's list of addresses is the largest). */
  requestBytes: 256 * 1024,
  /** How long a `GET inbox` may wait for mail. */
  waitSeconds: 25,
  /** Messages listed at once. */
  inboxPage: 50,
} as const;

/** Workspace parts one installation holds at most (`AGENT_MAIL_RELAY_LIMITS.workspaces`). */
export const AGENT_MAIL_RELAY_MAX_WORKSPACES = AGENT_MAIL_RELAY_LIMITS.workspaces;
/** A registration no workspace or address ever used is forgotten once this old (and quiet for an hour). */
export const AGENT_MAIL_RELAY_UNUSED_MS = 24 * 3600_000;
const AGENT_MAIL_RELAY_UNUSED_QUIET_MS = 3600_000;

/** The pub/sub topic that wakes an installation's waiting `GET inbox` when its mail arrives (on any replica). */
export const AGENT_MAIL_RELAY_TOPIC = "system:agent-mail-relay";

/** `lastSeenAt` (and the public address) move at most this often. */
const SEEN_EVERY_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A workspace part as `agentMailNameFrom` makes them, numbered: letters and digits. */
const PART = /^[a-z0-9]{1,30}$/;

/** An address an installation gives as its own: http(s), no user or password, at most 300 characters. */
function installationUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  try {
    const url = new URL(raw.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function orgIdOf(raw: unknown): string {
  if (typeof raw !== "string" || !UUID.test(raw)) throw new ValidationError("orgId must be the workspace's uuid");
  return raw.toLowerCase();
}

/** A new installation: its id and its secret, shown only now (the relay keeps the secret's hash). */
export async function registerAgentMailRelay(
  db: Database,
  input: { publicUrl?: unknown; version?: unknown },
): Promise<{ instanceId: string; secret: string }> {
  const secret = randomToken(32);
  const id = Bun.randomUUIDv7();
  await db.insert(installations).values({
    id,
    secretHash: sha256(secret),
    publicUrl: installationUrl(input.publicUrl),
    version: typeof input.version === "string" ? input.version.slice(0, 40) : null,
  });
  return { instanceId: id, secret };
}

/**
 * Who is calling, from `Authorization: Bearer <instanceId>.<secret>`. Unknown id or wrong secret: `unauthorized` (the
 * client registers again). Cut off by the operator: `blocked`. `publicUrl`: the address it says it has now, kept.
 */
export async function authenticateAgentMailRelay(
  db: Database,
  bearer: string | null | undefined,
  publicUrl?: string | null,
  now = new Date(),
): Promise<AgentMailRelayInstallation | "unauthorized" | "blocked"> {
  const token = (bearer ?? "").replace(/^Bearer\s+/i, "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0) return "unauthorized";
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(id) || !secret || secret.length > 200) return "unauthorized";
  const [row] = await db.select().from(installations).where(eq(installations.id, id)).limit(1);
  if (!row || !safeEqual(sha256(secret), row.secretHash)) return "unauthorized";
  if (row.blockedAt) return "blocked";
  const address = installationUrl(publicUrl);
  const moved = address !== null && address !== row.publicUrl;
  if (moved || now.getTime() - row.lastSeenAt.getTime() >= SEEN_EVERY_MS) {
    const set = { lastSeenAt: now, ...(moved ? { publicUrl: address } : {}) };
    await db.update(installations).set(set).where(eq(installations.id, row.id));
    Object.assign(row, set);
  }
  return row;
}

/** One request's share of the per-minute limit. */
export async function agentMailRelayRequestAllowed(rateLimiter: RateLimiter, installationId: string) {
  return rateLimiter.consume(`agent-mail-relay:m:${installationId}`, AGENT_MAIL_RELAY_LIMITS.perMinute);
}

/** The operator cuts an installation off (its requests refused, its addresses' mail bounced) or lets it back. */
export async function setAgentMailRelayInstallationBlocked(
  db: Database,
  installationId: string,
  blocked: boolean,
): Promise<boolean> {
  if (!UUID.test(installationId)) return false;
  const rows = await db
    .update(installations)
    .set({ blockedAt: blocked ? new Date() : null })
    .where(eq(installations.id, installationId))
    .returning({ id: installations.id });
  return rows.length > 0;
}

/**
 * The workspace part an installation's workspace holds, reserved now (`make`) or only said: the one it already holds,
 * else the first free of the part it asks for (`preferred`, what it keeps) and its name's part (`acme`, `acme2`…),
 * checked against this server's workspaces and every installation's.
 */
export async function claimRelayWorkspace(
  db: Database,
  installation: AgentMailRelayInstallation,
  input: { orgId?: unknown; name?: unknown; preferred?: unknown; make?: unknown },
): Promise<{ workspacePart: string; reserved: boolean }> {
  const orgId = orgIdOf(input.orgId);
  const held = async () => {
    const [row] = await db
      .select({ part: relayWorkspaces.workspacePart })
      .from(relayWorkspaces)
      .where(and(eq(relayWorkspaces.installationId, installation.id), eq(relayWorkspaces.remoteOrgId, orgId)))
      .limit(1);
    return row?.part ?? null;
  };
  const have = await held();
  if (have) return { workspacePart: have, reserved: true };
  const make = input.make !== false;
  const name = typeof input.name === "string" ? input.name.slice(0, 200) : "";
  const base = agentMailNameFrom(name) ?? `w${orgId.replace(/-/g, "").slice(0, 6)}`;
  const preferred = typeof input.preferred === "string" && PART.test(input.preferred) ? input.preferred : null;
  const candidates = [
    ...(preferred ? [preferred] : []),
    ...Array.from({ length: 50 }, (_, i) => (i === 0 ? base : `${base}${i + 1}`)),
  ];
  for (const candidate of candidates) {
    if (await agentMailPartTaken(db, candidate)) continue;
    if (!make) return { workspacePart: candidate, reserved: false };
    try {
      const got = await withMailNameLock(db, `part:${candidate}`, async (tx) => {
        if (await agentMailPartTaken(tx, candidate)) return null;
        // Counted under the installation's own lock, so two new workspaces at once never pass the cap together.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`agent-mail-relay-workspaces:${installation.id}`}))`,
        );
        const [count] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(relayWorkspaces)
          .where(eq(relayWorkspaces.installationId, installation.id));
        if ((count?.n ?? 0) >= AGENT_MAIL_RELAY_MAX_WORKSPACES)
          throw new ForbiddenError(
            `An installation holds at most ${AGENT_MAIL_RELAY_MAX_WORKSPACES} workspaces at DougBot's mail relay`,
            "workspace_limit",
          );
        const [row] = await tx
          .insert(relayWorkspaces)
          .values({ installationId: installation.id, remoteOrgId: orgId, workspacePart: candidate })
          .onConflictDoNothing()
          .returning({ part: relayWorkspaces.workspacePart });
        return row?.part ?? null;
      });
      if (got) return { workspacePart: got, reserved: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    // The same workspace asked twice at once: the other request reserved it.
    const now = await held();
    if (now) return { workspacePart: now, reserved: true };
  }
  throw new ConflictError("No free workspace part for this name", "workspace_taken");
}

/** An address on the relay's domain under the workspace part `part`: its agent's part checked, lowercase. */
function addressOf(raw: unknown, domain: string): { address: string; part: string } {
  const address = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const at = address.lastIndexOf("@");
  const local = at > 0 ? address.slice(0, at) : "";
  const dot = local.lastIndexOf(".");
  const agentPart = dot > 0 ? local.slice(0, dot) : "";
  const part = dot > 0 ? local.slice(dot + 1) : "";
  if (
    address.length > 320 ||
    at <= 0 ||
    address.slice(at + 1) !== domain ||
    agentMailAgentPart(agentPart) !== agentPart ||
    !PART.test(part)
  )
    throw new ValidationError(`Not an address at ${domain} in the shape agent.workspace@`, "invalid_address");
  return { address, part };
}

/**
 * Takes an address for an installation's workspace: under the workspace part that workspace holds, free here (no
 * mailbox of this server's, no other installation's), within the installation's limit. Taking it again is a no-op,
 * and says so (`created: false`): only the request that took it may let it go when what it was for didn't happen.
 */
export async function claimRelayAddress(
  db: Database,
  installation: AgentMailRelayInstallation,
  input: { orgId?: unknown; address?: unknown },
  domain: string,
): Promise<{ address: string; created: boolean }> {
  const orgId = orgIdOf(input.orgId);
  const { address, part } = addressOf(input.address, domain);
  const [workspace] = await db
    .select({ part: relayWorkspaces.workspacePart })
    .from(relayWorkspaces)
    .where(and(eq(relayWorkspaces.installationId, installation.id), eq(relayWorkspaces.remoteOrgId, orgId)))
    .limit(1);
  if (workspace?.part !== part)
    throw new ValidationError("The address isn't under this workspace's part", "workspace_unclaimed");
  try {
    return await withMailNameLock(db, `address:${address}`, async (tx) => {
      const [held] = await tx
        .select()
        .from(relayAddresses)
        .where(and(eq(relayAddresses.address, address), isNull(relayAddresses.revokedAt)))
        .limit(1);
      if (held) {
        if (held.installationId === installation.id && held.remoteOrgId === orgId) return { address, created: false };
        throw new ConflictError("That address is taken", "address_taken");
      }
      if (await agentMailAddressTaken(tx, address)) throw new ConflictError("That address is taken", "address_taken");
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(relayAddresses)
        .where(and(eq(relayAddresses.installationId, installation.id), isNull(relayAddresses.revokedAt)));
      if ((count?.n ?? 0) >= AGENT_MAIL_RELAY_LIMITS.addresses)
        throw new ConflictError(
          `An installation holds at most ${AGENT_MAIL_RELAY_LIMITS.addresses} addresses`,
          "address_limit",
        );
      await tx.insert(relayAddresses).values({ installationId: installation.id, remoteOrgId: orgId, address });
      return { address, created: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("That address is taken", "address_taken");
    throw error;
  }
}

/** Deletes inbox rows and their blobs. */
async function dropInbox(db: Database, blobs: BlobStore, rows: { id: string; rawKey: string }[]) {
  if (rows.length === 0) return;
  for (const r of rows) await blobs.delete(r.rawKey).catch(() => {});
  await db.delete(relayInbox).where(
    inArray(
      relayInbox.id,
      rows.map((r) => r.id),
    ),
  );
}

/** An installation lets an address go: free again everywhere, and the mail still waiting for it dropped. */
export async function releaseRelayAddress(
  deps: { db: Database; blobs: BlobStore },
  installation: AgentMailRelayInstallation,
  rawAddress: unknown,
): Promise<boolean> {
  const address = typeof rawAddress === "string" ? rawAddress.trim().toLowerCase() : "";
  if (!address || address.length > 320) throw new ValidationError("address is required", "invalid_address");
  const released = await deps.db
    .update(relayAddresses)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(relayAddresses.installationId, installation.id),
        eq(relayAddresses.address, address),
        isNull(relayAddresses.revokedAt),
      ),
    )
    .returning({ id: relayAddresses.id });
  const waiting = await deps.db
    .select({ id: relayInbox.id, rawKey: relayInbox.rawKey })
    .from(relayInbox)
    .where(
      and(eq(relayInbox.installationId, installation.id), eq(relayInbox.address, address), isNull(relayInbox.ackedAt)),
    );
  await dropInbox(deps.db, deps.blobs, waiting);
  return released.length > 0;
}

/**
 * The installation says every address it holds: the ones it holds here and didn't list are let go, the listed ones it
 * doesn't hold (lost at the relay, or let go while it couldn't say) are taken again with their workspace part, and the
 * ones another holds now come back as conflicts.
 */
export async function reconcileRelayAddresses(
  deps: { db: Database; blobs: BlobStore },
  installation: AgentMailRelayInstallation,
  input: { addresses?: unknown },
  domain: string,
): Promise<{ released: string[]; claimed: string[]; conflicts: string[] }> {
  const raw = Array.isArray(input.addresses) ? input.addresses : null;
  if (!raw || raw.length > AGENT_MAIL_RELAY_LIMITS.addresses * 2)
    throw new ValidationError(`addresses must be a list of at most ${AGENT_MAIL_RELAY_LIMITS.addresses * 2}`);
  const listed = new Map<string, string>();
  for (const item of raw) {
    const entry = item as { orgId?: unknown; address?: unknown };
    const address = typeof entry?.address === "string" ? entry.address.trim().toLowerCase() : "";
    if (!address) continue;
    listed.set(address, orgIdOf(entry.orgId));
  }
  const held = await deps.db
    .select({ address: relayAddresses.address, orgId: relayAddresses.remoteOrgId })
    .from(relayAddresses)
    .where(and(eq(relayAddresses.installationId, installation.id), isNull(relayAddresses.revokedAt)));
  const heldSet = new Set(held.map((h) => `${h.orgId}|${h.address}`));
  const released: string[] = [];
  for (const h of held) {
    if (listed.get(h.address) === h.orgId) continue;
    await releaseRelayAddress(deps, installation, h.address);
    released.push(h.address);
  }
  const claimed: string[] = [];
  const conflicts: string[] = [];
  for (const [address, orgId] of listed) {
    if (heldSet.has(`${orgId}|${address}`)) continue;
    try {
      const { part } = addressOf(address, domain);
      const workspace = await claimRelayWorkspace(deps.db, installation, {
        orgId,
        name: part,
        preferred: part,
        make: true,
      });
      if (workspace.workspacePart !== part) {
        conflicts.push(address);
        continue;
      }
      await claimRelayAddress(deps.db, installation, { orgId, address }, domain);
      claimed.push(address);
    } catch (error) {
      if (!(error instanceof ConflictError) && !(error instanceof ValidationError)) throw error;
      conflicts.push(address);
    }
  }
  return { released, claimed, conflicts };
}

export type RelayedAgentMailReceipt =
  /** Waiting for its installation. */
  | { outcome: "relayed"; id: string }
  /** The same delivery again: waiting already. */
  | { outcome: "duplicate"; id: string }
  /** No installation holds the address (or its installation is cut off): the Worker bounces it. */
  | { outcome: "unknown" }
  /** Its installation has as much waiting as it may: the Worker keeps the message and tries again later. */
  | { outcome: "full" };

/** Where a waiting message's raw source is kept in the relay's blob store. */
export const agentMailRelayRawKey = (installationId: string, id: string) =>
  `agent-mail-relay/${installationId}/${id}.eml`;

/**
 * A message the Email Worker posted for an address no mailbox here has (`receiveAgentMail` said `unknown`): kept for
 * the installation that holds the address, once per delivery, at most `keepMs`, and its waiting poll woken. The
 * signature is checked again here, so this never takes what the Worker didn't sign.
 */
export async function enqueueRelayedAgentMail(
  deps: { db: Database; mail?: MailAdapters | null; pubsub?: PubSub; now?: () => Date },
  headers: Headers,
  body: Uint8Array,
): Promise<RelayedAgentMailReceipt> {
  const agentMail = deps.mail?.agentMail;
  if (!agentMail || agentMail.mode === "relay" || !agentMail.secret) throw new NotFoundError("Agent mailboxes are off");
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const { delivery, to, from } = verifyAgentMail(agentMail.secret, headers, body, now);
  const [owner] = await db
    .select({ installationId: relayAddresses.installationId })
    .from(relayAddresses)
    .innerJoin(installations, eq(installations.id, relayAddresses.installationId))
    .where(and(eq(relayAddresses.address, to), isNull(relayAddresses.revokedAt), isNull(installations.blockedAt)))
    .limit(1);
  if (!owner) return { outcome: "unknown" };
  const { installationId } = owner;
  const same = and(
    eq(relayInbox.installationId, installationId),
    eq(relayInbox.address, to),
    eq(relayInbox.deliveryId, delivery),
  );
  const [already] = await db.select({ id: relayInbox.id }).from(relayInbox).where(same).limit(1);
  if (already) return { outcome: "duplicate", id: already.id };
  const [pending] = await db
    .select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${relayInbox.size}), 0)::bigint` })
    .from(relayInbox)
    .where(
      and(eq(relayInbox.installationId, installationId), isNull(relayInbox.ackedAt), gt(relayInbox.expiresAt, now)),
    );
  if (
    (pending?.n ?? 0) >= AGENT_MAIL_RELAY_LIMITS.pendingMessages ||
    Number(pending?.bytes ?? 0) + body.byteLength > AGENT_MAIL_RELAY_LIMITS.pendingBytes
  )
    return { outcome: "full" };
  const id = Bun.randomUUIDv7();
  const rawKey = agentMailRelayRawKey(installationId, id);
  await agentMail.blobs.put(rawKey, body, { contentType: "message/rfc822" });
  const [row] = await db
    .insert(relayInbox)
    .values({
      id,
      installationId,
      address: to,
      deliveryId: delivery,
      fromAddress: from || null,
      rawKey,
      size: body.byteLength,
      receivedAt: now,
      expiresAt: new Date(now.getTime() + AGENT_MAIL_RELAY_LIMITS.keepMs),
    })
    .onConflictDoNothing()
    .returning({ id: relayInbox.id });
  if (!row) {
    // Another replica took the same delivery between the read and the write.
    await agentMail.blobs.delete(rawKey).catch(() => {});
    const [other] = await db.select({ id: relayInbox.id }).from(relayInbox).where(same).limit(1);
    return { outcome: "duplicate", id: other?.id ?? "" };
  }
  await deps.pubsub
    ?.publish(AGENT_MAIL_RELAY_TOPIC, { type: "agent_mail_relay.inbox", installationId })
    .catch(() => {});
  return { outcome: "relayed", id: row.id };
}

/** What an installation sees of a waiting message (never its text: that is `raw`). */
export interface RelayInboxItem {
  id: string;
  address: string;
  deliveryId: string;
  from: string | null;
  size: number;
  receivedAt: string;
}

/** The installation's waiting messages, oldest first. */
export async function listRelayInbox(
  db: Database,
  installation: AgentMailRelayInstallation,
  input: { limit?: number; now?: Date } = {},
): Promise<RelayInboxItem[]> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), AGENT_MAIL_RELAY_LIMITS.inboxPage);
  const rows = await db
    .select()
    .from(relayInbox)
    .where(
      and(
        eq(relayInbox.installationId, installation.id),
        isNull(relayInbox.ackedAt),
        gt(relayInbox.expiresAt, input.now ?? new Date()),
      ),
    )
    .orderBy(relayInbox.receivedAt, relayInbox.id)
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    address: r.address,
    deliveryId: r.deliveryId,
    from: r.fromAddress,
    size: r.size,
    receivedAt: r.receivedAt.toISOString(),
  }));
}

/** One waiting message's raw source, only for its installation and while not taken. */
export async function getRelayInboxRaw(
  deps: { db: Database; blobs: BlobStore },
  installation: AgentMailRelayInstallation,
  id: string,
): Promise<Uint8Array | null> {
  if (!UUID.test(id)) return null;
  const [row] = await deps.db
    .select({ rawKey: relayInbox.rawKey })
    .from(relayInbox)
    .where(and(eq(relayInbox.id, id), eq(relayInbox.installationId, installation.id), isNull(relayInbox.ackedAt)))
    .limit(1);
  if (!row) return null;
  const blob = await deps.blobs.get(row.rawKey);
  return blob ? blob.body : null;
}

/** The installation took these messages: their sources go now, their rows at the next purge. */
export async function ackRelayInbox(
  deps: { db: Database; blobs: BlobStore },
  installation: AgentMailRelayInstallation,
  rawIds: unknown,
  now = new Date(),
): Promise<number> {
  if (!Array.isArray(rawIds) || rawIds.length > 200) throw new ValidationError("ids must be a list of at most 200");
  const ids = rawIds.filter((id): id is string => typeof id === "string" && UUID.test(id));
  if (ids.length === 0) return 0;
  const taken = await deps.db
    .update(relayInbox)
    .set({ ackedAt: now })
    .where(and(eq(relayInbox.installationId, installation.id), inArray(relayInbox.id, ids), isNull(relayInbox.ackedAt)))
    .returning({ rawKey: relayInbox.rawKey });
  for (const t of taken) await deps.blobs.delete(t.rawKey).catch(() => {});
  return taken.length;
}

/** Messages taken, and messages never taken in `keepMs`: their rows and sources deleted (the relay's hourly tick). */
export async function purgeExpiredRelayInbox(deps: { db: Database; blobs: BlobStore; now?: Date }): Promise<number> {
  const now = deps.now ?? new Date();
  let purged = 0;
  for (;;) {
    const rows = await deps.db
      .select({ id: relayInbox.id, rawKey: relayInbox.rawKey })
      .from(relayInbox)
      .where(or(isNotNull(relayInbox.ackedAt), lte(relayInbox.expiresAt, now)))
      .limit(500);
    await dropInbox(deps.db, deps.blobs, rows);
    purged += rows.length;
    if (rows.length < 500) return purged;
  }
}

/** Whether `fromAddress` is an address the installation holds now (exact, lowercase): the only ones it sends as. */
export async function verifyRelaySendOwnership(
  db: Database,
  installation: AgentMailRelayInstallation,
  fromAddress: string,
): Promise<boolean> {
  const address = fromAddress.trim().toLowerCase();
  if (!address || address !== fromAddress) return false;
  const [row] = await db
    .select({ id: relayAddresses.id })
    .from(relayAddresses)
    .where(
      and(
        eq(relayAddresses.installationId, installation.id),
        eq(relayAddresses.address, address),
        isNull(relayAddresses.revokedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Registrations that never held a workspace or an address are deleted (the relay's hourly tick) once
 * `AGENT_MAIL_RELAY_UNUSED_MS` old and quiet for an hour: anyone can register, so unused rows can't pile up. One that
 * holds anything stays.
 */
export async function forgetUnusedAgentMailRelayInstallations(db: Database, now = new Date()): Promise<number> {
  const gone = await db
    .delete(installations)
    .where(
      and(
        lt(installations.createdAt, new Date(now.getTime() - AGENT_MAIL_RELAY_UNUSED_MS)),
        lt(installations.lastSeenAt, new Date(now.getTime() - AGENT_MAIL_RELAY_UNUSED_QUIET_MS)),
        isNull(installations.blockedAt),
        sql`not exists (select 1 from ${relayWorkspaces} where ${relayWorkspaces.installationId} = ${installations.id})`,
        sql`not exists (select 1 from ${relayAddresses} where ${relayAddresses.installationId} = ${installations.id} and ${relayAddresses.revokedAt} is null)`,
        sql`not exists (select 1 from ${relayInbox} where ${relayInbox.installationId} = ${installations.id})`,
      ),
    )
    .returning({ id: installations.id });
  return gone.length;
}
