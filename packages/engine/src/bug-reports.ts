import { createHash, randomBytes } from "node:crypto";
import type { PubSub } from "@talos/adapters";
import { and, asc, type Database, desc, eq, gt, inArray, isNotNull, isNull, like, lt, or, schema } from "@talos/db";
import { caches } from "./cache";
import { currentSessionTitle } from "./conversation-sessions";
import { openDm, personAgentDmKey } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { can, getMembership, joinOrganization, type Membership, removeMember } from "./organizations";

const { agentRuns, agents, bugReportInvites, channels, messages, organizationMembers, organizations, users } = schema;

/**
 * Report a bug (docs/adr/doug-0064-report-a-bug.md): `/reportabug` is a door into one workspace the operator set aside
 * (`BUG_REPORTS_ORG_ID`) and one agent there (`BUG_REPORTS_AGENT_ID`) that fixes what people report. Whoever signs in
 * and sends a report joins that workspace as a plain member, and the report goes to their own DM with the agent, so
 * the agent's work shows there as any conversation's does and nobody reads another's reports.
 */
export interface BugReportDesk {
  orgId: string;
  agentId: string;
  /** `BUG_REPORTS_GITHUB_TOKEN`: reads the repository's pull requests when it is private. */
  githubToken?: string;
}

/** The desk this server keeps, or null when the operator set none (both ids are needed). */
export function bugReportDesk(config: {
  BUG_REPORTS_ORG_ID?: string | undefined;
  BUG_REPORTS_AGENT_ID?: string | undefined;
  BUG_REPORTS_GITHUB_TOKEN?: string | undefined;
}): BugReportDesk | null {
  const orgId = config.BUG_REPORTS_ORG_ID;
  const agentId = config.BUG_REPORTS_AGENT_ID;
  const githubToken = config.BUG_REPORTS_GITHUB_TOKEN;
  return orgId && agentId ? { orgId, agentId, ...(githubToken ? { githubToken } : {}) } : null;
}

/**
 * For whoever only reports, the desk's workspace is not a workspace of theirs: the page is all they see of it, so the
 * apps don't list it (`GET /me`). Its owner and whoever manages its agents keep it, to follow the reports there.
 */
export function hidesBugDesk(
  desk: BugReportDesk | null,
  membership: Pick<Membership, "orgId" | "role" | "permissions">,
): boolean {
  return (
    desk !== null && membership.orgId === desk.orgId && membership.role !== "owner" && !can(membership, "manage_agents")
  );
}

/** What the page shows before anything is sent: who answers, whether the person is in, and their conversation. */
export interface BugReportDeskView {
  agent: { id: string; name: string; handle: string };
  workspace: { id: string; name: string };
  member: boolean;
  /** The person's DM with the agent, where their reports went; null before the first. */
  channelId: string | null;
}

/** The desk as the page shows it, or null when its agent or workspace is gone (archived, deleted). */
export async function bugReportDeskView(
  db: Database,
  desk: BugReportDesk,
  userId: string,
): Promise<BugReportDeskView | null> {
  const [row] = await db
    .select({
      agentId: agents.id,
      agentName: agents.name,
      handle: agents.handle,
      orgId: organizations.id,
      orgName: organizations.name,
    })
    .from(agents)
    .innerJoin(organizations, eq(organizations.id, agents.orgId))
    .where(and(eq(agents.id, desk.agentId), eq(agents.orgId, desk.orgId), isNull(agents.archivedAt)));
  if (!row) return null;
  const member = (await getMembership(db, userId, desk.orgId)) !== null;
  const [dm] = member
    ? await db
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.orgId, desk.orgId), eq(channels.dmKey, personAgentDmKey(userId, desk.agentId))))
    : [];
  return {
    agent: { id: row.agentId, name: row.agentName, handle: row.handle },
    workspace: { id: row.orgId, name: row.orgName },
    member,
    channelId: dm?.id ?? null,
  };
}

/**
 * Who reported, as the DM's topic, which the agent reads with the conversation (`context.ts`): the name and the address
 * the person signed in with, so the agent makes them the author of its commits and names them in the pull request
 * (docs/adr/doug-0064-report-a-bug.md, addendum "the reporter signs"). Git's own form, `Name <address>`.
 */
export function reporterTopic(person: { name: string; email: string }): string {
  const name = person.name.replace(/[<>\n\r]/g, " ").trim() || person.email;
  return `Bug report by: ${name} <${person.email}>`;
}

/**
 * Opens a report for someone in the desk's workspace (through an invitation, `claimBugInvite`, or coming in now,
 * `enterBugDesk`; someone revoked is refused with `bug_report.invite_only`) and gets their DM with the agent, opened as they would open it, so the
 * agent's audience still decides. Its topic says who reported (`reporterTopic`). The page then uploads the files to that
 * DM and posts the report there.
 */
export async function openBugReport(
  deps: { db: Database; pubsub?: PubSub },
  desk: BugReportDesk,
  userId: string,
): Promise<{ orgId: string; agentId: string; channelId: string }> {
  const { db } = deps;
  // Open to anyone signed in (addendum "open to anyone"): whoever isn't in yet comes in now, unless revoked.
  await enterBugDesk(db, desk, userId);
  const channel = await openDm(db, userId, desk.orgId, { agentId: desk.agentId }, { pubsub: deps.pubsub });
  const [person] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId));
  const topic = person ? reporterTopic(person) : null;
  // Kept in step with the account: a name changed since the last report signs the next commits.
  if (topic && channel.topic !== topic) {
    await db
      .update(channels)
      .set({ topic })
      .where(and(eq(channels.orgId, desk.orgId), eq(channels.id, channel.id)));
    caches.channels.delete(`${desk.orgId}:${channel.id}`);
  }
  return { orgId: desk.orgId, agentId: desk.agentId, channelId: channel.id };
}

/**
 * The repository the desk's agent fixes, and whose pull requests the page lists. Read without a key while it is
 * public; a private one answers only with `BUG_REPORTS_GITHUB_TOKEN`, else every pull request reads `unknown`.
 */
export const BUG_REPORTS_REPO = "TALOSAPP/talos";

/**
 * A pull request the agent opened for the person, as the page lists it (docs/adr/doug-0064-report-a-bug.md, addendum
 * "my pull requests"): `state` from GitHub (`unknown` when GitHub didn't answer), and `deployed` whether this server
 * runs a commit that has its merge (null when it can't say: not merged, or the server doesn't know its own commit).
 */
export interface ReportPull {
  number: number;
  url: string;
  title: string | null;
  state: "open" | "closed" | "merged" | "unknown";
  mergedAt: string | null;
  deployed: boolean | null;
  /** When the agent first linked it in the conversation. */
  linkedAt: string;
}

const PULL_LINK = new RegExp(`https://github\\.com/${BUG_REPORTS_REPO.replace("/", "\\/")}/pull/(\\d+)`, "gi");

/** What GitHub said about a pull request, kept a while: without a token GitHub takes 60 calls an hour from one address. */
const pullCache = new Map<string, { at: number; value: unknown }>();
const PULL_TTL_MS = 2 * 60_000;

async function gitHubJson<T>(
  fetcher: typeof fetch,
  path: string,
  token: string | undefined,
  keepFor = PULL_TTL_MS,
): Promise<T | null> {
  const hit = pullCache.get(path);
  if (hit && Date.now() - hit.at < keepFor) return hit.value as T | null;
  let value: T | null = null;
  try {
    const res = await fetcher(`https://api.github.com/repos/${BUG_REPORTS_REPO}${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "talos-bug-reports",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return hit ? (hit.value as T | null) : null;
    value = (await res.json()) as T;
  } catch {
    return hit ? (hit.value as T | null) : null;
  }
  pullCache.set(path, { at: Date.now(), value });
  return value;
}

/** Forgets what GitHub said, for tests. */
export function clearReportPullCache() {
  pullCache.clear();
}

/**
 * The pull requests the desk's agent linked in the person's DM, every session of it, newest first, each with what
 * GitHub says of it and whether it reached this server: merged, and the commit this server runs (`DOUG_COMMIT`)
 * already holds its merge commit (GitHub's compare says the running commit is ahead of it or the same). Empty before
 * the first report.
 */
export async function bugReportPulls(
  deps: { db: Database; fetch?: typeof fetch },
  desk: BugReportDesk,
  userId: string,
  runningCommit: string | null | undefined,
): Promise<ReportPull[]> {
  const { db } = deps;
  const fetcher = deps.fetch ?? fetch;
  const [dm] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, desk.orgId), eq(channels.dmKey, personAgentDmKey(userId, desk.agentId))));
  if (!dm) return [];
  const rows = await db
    .select({ body: messages.body, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, desk.orgId),
        eq(messages.channelId, dm.id),
        eq(messages.authorType, "agent"),
        like(messages.body, "%/pull/%"),
      ),
    )
    .orderBy(asc(messages.createdAt));
  const linked = new Map<number, string>();
  for (const row of rows) {
    for (const hit of row.body.matchAll(PULL_LINK)) {
      const n = Number(hit[1]);
      if (!linked.has(n)) linked.set(n, row.createdAt.toISOString());
    }
  }
  const pulls = await Promise.all(
    [...linked].map(async ([n, linkedAt]): Promise<ReportPull> => {
      const url = `https://github.com/${BUG_REPORTS_REPO}/pull/${n}`;
      const pr = await gitHubJson<{
        title?: string;
        state?: string;
        merged_at?: string | null;
        merge_commit_sha?: string | null;
      }>(fetcher, `/pulls/${n}`, desk.githubToken);
      if (!pr) return { number: n, url, title: null, state: "unknown", mergedAt: null, deployed: null, linkedAt };
      const merged = Boolean(pr.merged_at);
      const state = merged ? "merged" : pr.state === "open" ? "open" : "closed";
      let deployed: boolean | null = null;
      if (merged && pr.merge_commit_sha && runningCommit) {
        // A merge reached is reached for good: kept until the server restarts with another commit.
        const compare = await gitHubJson<{ status?: string }>(
          fetcher,
          `/compare/${pr.merge_commit_sha}...${runningCommit}`,
          desk.githubToken,
          Number.POSITIVE_INFINITY,
        );
        deployed = compare?.status ? compare.status === "ahead" || compare.status === "identical" : null;
      }
      return { number: n, url, title: pr.title ?? null, state, mergedAt: pr.merged_at ?? null, deployed, linkedAt };
    }),
  );
  return pulls.sort((a, b) => b.linkedAt.localeCompare(a.linkedAt));
}

/**
 * `/reportabug` by invitation (docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"): the operator makes
 * links, one per person, and the first signed-in person to open one becomes a member of the desk's workspace for good;
 * the link is spent. Only the token's hash is kept, so a link is shown once, when made.
 */
const inviteHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The address of an invitation, on this server. */
export const bugInviteUrl = (publicUrl: string, token: string) =>
  `${publicUrl.replace(/\/$/, "")}/reportabug?convite=${encodeURIComponent(token)}`;

/** Makes one invitation per label (whom it is for, or null), each a fresh token; answers the tokens, never kept. */
export async function createBugInvites(
  db: Database,
  desk: BugReportDesk,
  labels: (string | null)[],
): Promise<{ id: string; token: string; label: string | null }[]> {
  const made = labels.map((label) => ({ id: Bun.randomUUIDv7(), token: randomBytes(24).toString("base64url"), label }));
  if (made.length === 0) return [];
  await db.insert(bugReportInvites).values(
    made.map((m) => ({
      id: m.id,
      orgId: desk.orgId,
      tokenHash: inviteHash(m.token),
      label: m.label?.slice(0, 120) ?? null,
    })),
  );
  return made;
}

/** Ends every invitation not spent yet: their links stop working. Answers how many. */
export async function revokeBugInvites(db: Database, desk: BugReportDesk, now = new Date()): Promise<number> {
  const ended = await db
    .update(bugReportInvites)
    .set({ revokedAt: now })
    .where(
      and(eq(bugReportInvites.orgId, desk.orgId), isNull(bugReportInvites.usedAt), isNull(bugReportInvites.revokedAt)),
    )
    .returning({ id: bugReportInvites.id });
  return ended.length;
}

/**
 * Opens an invitation: a signed-in person not yet in the workspace joins it as a member and the link is spent, in one
 * transaction (two people at once: one gets in, the other reads `bug_report.invite_used`). Someone already in keeps
 * the link unspent (`member`). An unknown or revoked link is `bug_report.invite_invalid`.
 */
export async function claimBugInvite(
  db: Database,
  desk: BugReportDesk,
  userId: string,
  token: string,
  now = new Date(),
): Promise<"joined" | "member"> {
  if (await getMembership(db, userId, desk.orgId)) return "member";
  return db.transaction(async (tx) => {
    const [invite] = await tx
      .select({ id: bugReportInvites.id, usedAt: bugReportInvites.usedAt, revokedAt: bugReportInvites.revokedAt })
      .from(bugReportInvites)
      .where(and(eq(bugReportInvites.orgId, desk.orgId), eq(bugReportInvites.tokenHash, inviteHash(token))))
      .for("update");
    if (!invite || invite.revokedAt)
      throw new NotFoundError("This invitation doesn't exist", "bug_report.invite_invalid");
    if (invite.usedAt) throw new ConflictError("This invitation was already used", "bug_report.invite_used");
    await joinOrganization(tx, desk.orgId, userId, "member");
    await tx
      .update(bugReportInvites)
      .set({ usedAt: now, usedByUserId: userId })
      .where(eq(bugReportInvites.id, invite.id));
    return "joined" as const;
  });
}

/**
 * `/reportabug` open to anyone signed in (docs/adr/doug-0064-report-a-bug.md, addendum "open to anyone"): whoever
 * comes in becomes a member of the desk's workspace, with a row of their own among the invitations (no label, already
 * used), so the operator's panel lists them, follows them and can revoke them as any partner. Someone revoked stays
 * out (`bug_report.invite_only`). `member` when they were in already.
 */
export async function enterBugDesk(
  db: Database,
  desk: BugReportDesk,
  userId: string,
  now = new Date(),
): Promise<"joined" | "member"> {
  if (await getMembership(db, userId, desk.orgId)) return "member";
  const rows = await db
    .select({ revokedAt: bugReportInvites.revokedAt })
    .from(bugReportInvites)
    .where(and(eq(bugReportInvites.orgId, desk.orgId), eq(bugReportInvites.usedByUserId, userId)));
  if (rows.length > 0 && rows.every((r) => r.revokedAt !== null)) {
    throw new ForbiddenError("Your access to bug reports was removed", "bug_report.invite_only");
  }
  await db.transaction(async (tx) => {
    await joinOrganization(tx, desk.orgId, userId, "member");
    if (rows.length === 0)
      await tx.insert(bugReportInvites).values({
        id: Bun.randomUUIDv7(),
        orgId: desk.orgId,
        tokenHash: inviteHash(randomBytes(24).toString("base64url")),
        label: null,
        usedAt: now,
        usedByUserId: userId,
        lastSeenAt: now,
      });
  });
  return "joined";
}

/** TALOS's Android build while Google Play doesn't list it (the APK the apps' download pages offer). */
export const ANDROID_APK_URL = "https://pub-d5869872b1f7426ba9aacb30ed325b04.r2.dev/doug-android.apk";

let apkSeen: { at: number; value: string | null } | null = null;

/**
 * When the Android APK was last published (its `Last-Modified`), for the page's versions: the APK carries no version
 * the server can read without downloading it. Kept ten minutes; null when it can't be read.
 */
export async function androidApkUpdatedAt(
  fetcher: typeof fetch = fetch,
  url = ANDROID_APK_URL,
): Promise<string | null> {
  if (apkSeen && Date.now() - apkSeen.at < 10 * 60_000) return apkSeen.value;
  let value: string | null = null;
  try {
    const res = await fetcher(url, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    const modified = res.ok ? res.headers.get("last-modified") : null;
    value = modified && !Number.isNaN(Date.parse(modified)) ? new Date(modified).toISOString() : null;
  } catch {
    value = apkSeen?.value ?? null;
  }
  apkSeen = { at: Date.now(), value };
  return value;
}

/** Forgets the APK's date, for tests. */
export function clearAndroidApkSeen() {
  apkSeen = null;
}

/** How often a partner's "last seen" is written: the page asks who is on every 30 s, so a minute keeps it fresh. */
const SEEN_EVERY_MS = 60_000;

/** The person who came in through an invitation has the page open: their "last seen", written at most once a minute. */
export async function touchBugReporter(db: Database, desk: BugReportDesk, userId: string, now = new Date()) {
  await db
    .update(bugReportInvites)
    .set({ lastSeenAt: now })
    .where(
      and(
        eq(bugReportInvites.orgId, desk.orgId),
        eq(bugReportInvites.usedByUserId, userId),
        isNull(bugReportInvites.revokedAt),
        or(
          isNull(bugReportInvites.lastSeenAt),
          lt(bugReportInvites.lastSeenAt, new Date(now.getTime() - SEEN_EVERY_MS)),
        ),
      ),
    );
}

/**
 * An invitation as the operator's panel lists it (docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"):
 * `pending` (made, not opened), `accepted` (a person came in, no pull request yet), `producing` (the agent opened at
 * least one for them), `revoked`. The person's pull requests counted from their conversation (`bugReportPulls`).
 */
export interface BugInviteView {
  id: string;
  label: string | null;
  state: "pending" | "accepted" | "producing" | "revoked";
  createdAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  lastSeenAt: string | null;
  person: { id: string; name: string; email: string } | null;
  pulls: { opened: number; merged: number; deployed: number; lastAt: string | null };
}

/** Every invitation, newest first, with who used it and their pull requests. */
export async function listBugInvites(
  deps: { db: Database; fetch?: typeof fetch },
  desk: BugReportDesk,
  runningCommit: string | null | undefined,
): Promise<BugInviteView[]> {
  const rows = await deps.db
    .select({
      id: bugReportInvites.id,
      label: bugReportInvites.label,
      createdAt: bugReportInvites.createdAt,
      usedAt: bugReportInvites.usedAt,
      revokedAt: bugReportInvites.revokedAt,
      lastSeenAt: bugReportInvites.lastSeenAt,
      userId: users.id,
      name: users.name,
      email: users.email,
    })
    .from(bugReportInvites)
    .leftJoin(users, eq(users.id, bugReportInvites.usedByUserId))
    .where(eq(bugReportInvites.orgId, desk.orgId))
    .orderBy(desc(bugReportInvites.createdAt));
  return Promise.all(
    rows.map(async (r): Promise<BugInviteView> => {
      const pulls = r.userId ? await bugReportPulls(deps, desk, r.userId, runningCommit) : [];
      const counts = {
        opened: pulls.length,
        merged: pulls.filter((p) => p.state === "merged").length,
        deployed: pulls.filter((p) => p.deployed === true).length,
        lastAt: pulls[0]?.linkedAt ?? null,
      };
      const state = r.revokedAt ? "revoked" : !r.usedAt ? "pending" : counts.opened > 0 ? "producing" : "accepted";
      return {
        id: r.id,
        label: r.label,
        state,
        createdAt: r.createdAt.toISOString(),
        usedAt: r.usedAt?.toISOString() ?? null,
        revokedAt: r.revokedAt?.toISOString() ?? null,
        lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
        person: r.userId && r.name !== null && r.email !== null ? { id: r.userId, name: r.name, email: r.email } : null,
        pulls: counts,
      };
    }),
  );
}

/**
 * Revokes one invitation: its link stops working, and whoever came in through it leaves the workspace (their
 * conversation stays, for the record; the workspace's owner removes them, as a member's removal goes). Revoking again
 * answers the same. Null when there's no such invitation.
 */
export async function revokeBugInvite(
  deps: { db: Database; pubsub?: PubSub },
  desk: BugReportDesk,
  inviteId: string,
  now = new Date(),
): Promise<{ revoked: boolean; removed: boolean } | null> {
  const { db } = deps;
  const [invite] = await db
    .select({ usedBy: bugReportInvites.usedByUserId, revokedAt: bugReportInvites.revokedAt })
    .from(bugReportInvites)
    .where(and(eq(bugReportInvites.orgId, desk.orgId), eq(bugReportInvites.id, inviteId)));
  if (!invite) return null;
  if (!invite.revokedAt) {
    await db.update(bugReportInvites).set({ revokedAt: now }).where(eq(bugReportInvites.id, inviteId));
  }
  let removed = false;
  if (invite.usedBy) {
    const member = await getMembership(db, invite.usedBy, desk.orgId);
    const [owner] = await db
      .select({ id: organizationMembers.userId })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, desk.orgId), eq(organizationMembers.role, "owner")))
      .limit(1);
    // Only a plain member who came in this way: never the owner, never someone who manages the desk.
    if (member && owner && member.role === "member" && !can(member, "manage_agents")) {
      await removeMember(db, owner.id, desk.orgId, invite.usedBy, { pubsub: deps.pubsub });
      caches.membership.delete(`${desk.orgId}:${invite.usedBy}`);
      removed = true;
    }
  }
  return { revoked: true, removed };
}

/** Seen this recently, a partner is on the page now (it asks every 30 s, and writes "last seen" once a minute). */
export const ON_NOW_MS = 3 * 60_000;

/**
 * Another partner developer on the page now (docs/adr/doug-0064-report-a-bug.md, addendum "who else is on"): their name
 * and what they work on, their current session's title (its first line, or its summary's once written), and whether
 * the agent is at work on it. Never their conversation itself.
 */
export interface BugDeskPeer {
  id: string;
  name: string;
  title: string | null;
  working: boolean;
  seenAt: string;
}

/** The other partners on the page now, the most recently seen first. */
export async function bugDeskNow(
  db: Database,
  desk: BugReportDesk,
  userId: string,
  now = new Date(),
): Promise<BugDeskPeer[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, seenAt: bugReportInvites.lastSeenAt })
    .from(bugReportInvites)
    .innerJoin(users, eq(users.id, bugReportInvites.usedByUserId))
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, desk.orgId), eq(organizationMembers.userId, bugReportInvites.usedByUserId)),
    )
    .where(
      and(
        eq(bugReportInvites.orgId, desk.orgId),
        isNull(bugReportInvites.revokedAt),
        isNotNull(bugReportInvites.lastSeenAt),
        gt(bugReportInvites.lastSeenAt, new Date(now.getTime() - ON_NOW_MS)),
      ),
    )
    .orderBy(desc(bugReportInvites.lastSeenAt));
  const peers = rows.filter((r) => r.id !== userId);
  if (peers.length === 0) return [];
  const dms = await db
    .select({ id: channels.id, dmKey: channels.dmKey })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, desk.orgId),
        inArray(
          channels.dmKey,
          peers.map((p) => personAgentDmKey(p.id, desk.agentId)),
        ),
      ),
    );
  const dmOf = new Map(dms.map((d) => [d.dmKey, d.id]));
  const dmIds = dms.map((d) => d.id);
  const busy =
    dmIds.length > 0
      ? await db
          .selectDistinct({ channelId: agentRuns.channelId })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.orgId, desk.orgId),
              eq(agentRuns.agentId, desk.agentId),
              inArray(agentRuns.channelId, dmIds),
              inArray(agentRuns.status, ["queued", "running", "waiting_approval", "waiting_input"]),
            ),
          )
      : [];
  const working = new Set(busy.map((b) => b.channelId));
  // The first name alone: enough to know who is on, and less of the account shown to the others.
  const shortName = (name: string) => name.trim().split(/\s+/)[0] || name;
  return Promise.all(
    peers.map(async (p): Promise<BugDeskPeer> => {
      const channelId = dmOf.get(personAgentDmKey(p.id, desk.agentId)) ?? null;
      const title = channelId ? await currentSessionTitle(db, desk.orgId, channelId) : null;
      return {
        id: p.id,
        name: shortName(p.name),
        title,
        working: channelId !== null && working.has(channelId),
        seenAt: (p.seenAt ?? now).toISOString(),
      };
    }),
  );
}

/** A pull request the desk's agent opened, with whom it was for, as the operator's panel lists them. */
export interface DeskPull extends Omit<ReportPull, "title"> {
  person: { id: string; name: string; email: string };
}

/**
 * Every pull request the desk's agent linked in anyone's conversation (docs/adr/doug-0064-report-a-bug.md, addendum
 * "the owner's pull requests"), newest first, each with its reporter, its state on GitHub and whether it runs here.
 * No title: the operator's panel reads GitHub itself.
 */
export async function listDeskPulls(
  deps: { db: Database; fetch?: typeof fetch },
  desk: BugReportDesk,
  runningCommit: string | null | undefined,
): Promise<DeskPull[]> {
  const people = await deps.db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(eq(organizationMembers.orgId, desk.orgId));
  const all = await Promise.all(
    people.map(async (person) =>
      (await bugReportPulls(deps, desk, person.id, runningCommit)).map(
        ({ title: _title, ...pull }): DeskPull => ({ ...pull, person }),
      ),
    ),
  );
  return all.flat().sort((a, b) => b.linkedAt.localeCompare(a.linkedAt));
}
