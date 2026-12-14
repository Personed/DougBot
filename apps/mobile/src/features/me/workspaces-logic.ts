import type { OrgSummary } from "@talos/client";
import { CLOUD_SERVER, serverHost } from "@talos/client/lib/server";

/** A server's workspaces in Workspaces (ADR 0154), or one of its accounts' (ADR 0183), each with its unread count. */
export interface ServerWorkspaces {
  /** The place these are read from and opened in: a server, or one of its accounts (ADR 0183). */
  place: string;
  /** Its server's address. */
  server: string;
  /** Whose account it is, when known. */
  email: string | null;
  /** The phone is signed in to this server with more than one account: each group says whose it is. */
  several: boolean;
  /** Its header: "TALOS" for the Cloud, the address for any other. */
  host: string;
  /** The server the app is on now. */
  current: boolean;
  orgs: (OrgSummary & { unread: number })[];
  /** It didn't answer and nothing is known of it. */
  failed: boolean;
  /** It didn't answer this time, but its workspaces are known: they stay in the list, faded. */
  quiet: boolean;
}

/** The servers Workspaces lists (pure): the ones signed in to, in the order added, and the current one if it isn't yet. */
export const orderedServers = (signedIn: readonly string[], current: string): string[] =>
  signedIn.includes(current) ? [...signedIn] : [current, ...signedIn];

/** One server's group (pure): its workspaces with their unread counts (0 when the server didn't say). */
export function workspacesOf(input: {
  server: string;
  /** The server's own address when left out (its first account). */
  place?: string;
  email?: string | null;
  several?: boolean;
  current: boolean;
  orgs: readonly OrgSummary[];
  unread: readonly { orgId: string; unread: number }[];
  failed: boolean;
}): ServerWorkspaces {
  const counts = new Map(input.unread.map((u) => [u.orgId, u.unread]));
  return {
    place: input.place ?? input.server,
    server: input.server,
    email: input.email ?? null,
    several: input.several === true,
    host: input.server === CLOUD_SERVER ? "TALOS" : serverHost(input.server),
    current: input.current,
    orgs: input.orgs.map((o) => ({ ...o, unread: counts.get(o.id) ?? 0 })),
    failed: input.failed && input.orgs.length === 0,
    quiet: input.failed && input.orgs.length > 0,
  };
}

/** What's unread outside the workspace open now (pure): Você's "Workspaces · N". */
export const unreadElsewhere = (groups: readonly ServerWorkspaces[], openOrgId: string | null): number =>
  groups.reduce((sum, g) => sum + g.orgs.reduce((n, o) => n + (g.current && o.id === openOrgId ? 0 : o.unread), 0), 0);

/** One row of the workspace switcher (the redesign's "Seus workspaces"): the workspace and where it lives. */
export interface SwitcherRow {
  group: ServerWorkspaces;
  org: OrgSummary & { unread: number };
  /** The workspace open now: the check, never a count. */
  here: boolean;
  /** Where it lives: its server's host ("talos.app"). */
  place: string;
  /** The open one's account, its name before the @ ("ana@"); null for every other row or when not known. */
  whose: string | null;
  /** It is another account's than the open one's (the mock's "farol.talos.app · outra conta"). */
  otherAccount: boolean;
}

/** An address's name before the @, with it ("ana@"): whose account, short. */
export const accountShort = (email: string | null | undefined): string | null => {
  const at = email?.indexOf("@") ?? -1;
  return email && at > 0 ? email.slice(0, at + 1) : null;
};

/**
 * Every workspace of every place in one list (pure): the open one first, then the others in their places' order. A
 * place that didn't answer and knows none gives no row (its group says so where the page lists them).
 */
export function switcherRows(groups: readonly ServerWorkspaces[], currentOrgId: string | null): SwitcherRow[] {
  // The account open now: the open one says whose it is, another account's say so (the mock's "outra conta").
  const mine = groups.find((g) => g.current)?.email ?? null;
  const rows = groups.flatMap((group) =>
    group.failed
      ? []
      : group.orgs.map((org) => {
          const here = group.current && org.id === currentOrgId;
          return {
            group,
            org,
            here,
            place: group.host,
            whose: here ? accountShort(group.email) : null,
            otherAccount: !here && mine !== null && group.email !== null && group.email !== mine,
          };
        }),
  );
  return [...rows.filter((r) => r.here), ...rows.filter((r) => !r.here)];
}
