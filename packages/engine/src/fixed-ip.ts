import {
  EGRESS_UPSTREAM_PROTOCOL,
  type EgressUpstream,
  type KeyWrapper,
  type MediaProxy,
  parseEgressUpstream,
  ZimMediaError,
  type ZimMediaProxy,
} from "@talos/adapters";
import { and, type Database, eq, gte, isNull, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { openSecret, sealSecret } from "./crypto";
import { ForbiddenError, MisconfiguredError, ValidationError } from "./errors";
import type { MachineCaller } from "./machine-hub";
import type { MachineRow } from "./machines";
import { can, getMembership, requirePermission } from "./organizations";

/**
 * The fixed Brazilian IP (docs/adr/doug-0075-ip-fixo.md): a workspace rents one residential address from the Zim
 * Mídia service, paid monthly from its credits, and its agents' web traffic leaves through it when no person's
 * computer lends its internet (ADR 0237). The way out, in order: a connector (unchanged), a person's lent internet,
 * the fixed IP, the server's or computer's own address. The proxy's credentials are sealed in
 * `organization_settings.fixed_ip_proxy` and reach only this server's own reads and its computers' runners, in memory.
 */

export type FixedIpStatus = "off" | "on" | "no_credit" | "none_available";

export interface FixedIpView {
  /** This server has the add-on (the Zim Mídia service). */
  available: boolean;
  /** The workspace turned it on. */
  on: boolean;
  /** What the wallet said last: `on` (the agents use it), `no_credit`, `none_available`, `off`. */
  status: FixedIpStatus;
  /** The month's price in credits. */
  monthlyCredits: number | null;
  /** When the next month is charged. */
  renewsAt: string | null;
  /** The country the address is in, while on. */
  country: "BR" | null;
  /** The person may turn it on and off (`configure`). */
  editable: boolean;
}

/** Which computers chain to the fixed IP: the workspace's own ones (a person's own computer keeps its own internet). */
export function usesFixedIp(m: Pick<MachineRow, "kind" | "belongsToWorkspace" | "egressShare">): boolean {
  return (
    m.kind === "managed" || m.kind === "host" || (m.kind === "connected" && m.belongsToWorkspace && !m.egressShare)
  );
}

/** Credentials read again from the row at most this often per workspace. */
const UPSTREAM_TTL_MS = 60_000;
/** The wallet is asked for a new address at most this often per workspace. */
const REPLACE_EVERY_MS = 30 * 60_000;
const aad = (orgId: string) => `fixed-ip:${orgId}`;
const MONTHLY_DEFAULT = 500;

export interface FixedIpDeps {
  db: Database;
  /** The Zim Mídia service's fixed IP; null: this server has none. */
  media: ZimMediaProxy | null;
  /** Whether that service's wallet was ever reached (`ZimMedia.known`); absent: it is the server's own. */
  walletKnown?: () => boolean;
  keyWrappers: KeyWrapper[];
  /** The machine hub, once it exists (it is built after this): computers are told when their way out changes. */
  hub?: () => Pick<MachineCaller, "call"> | null;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
  now?: () => number;
}

export function createFixedIp(deps: FixedIpDeps) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; upstream: Promise<EgressUpstream | null> }>();
  const replacedAt = new Map<string, number>();

  async function settingsOf(orgId: string) {
    const s = schema.organizationSettings;
    const [row] = await deps.db
      .select({ on: s.fixedIp, status: s.fixedIpStatus, proxy: s.fixedIpProxy, renewsAt: s.fixedIpRenewsAt })
      .from(s)
      .where(eq(s.orgId, orgId));
    return { on: row?.on ?? false, status: row?.status ?? "off", proxy: row?.proxy ?? null, renewsAt: row?.renewsAt };
  }

  /** Keeps what the wallet answered: the switch, its status, the sealed proxy and the next charge. */
  async function store(orgId: string, on: boolean, answer: Pick<MediaProxy, "status" | "proxy" | "renewsAt">) {
    const upstream = answer.status === "on" ? parseEgressUpstream(answer.proxy) : null;
    const wrapper = deps.keyWrappers[0];
    if (upstream && !wrapper)
      throw new MisconfiguredError("No key wrapper to seal the fixed IP's credentials", "fixed_ip.no_key");
    const sealed = upstream && wrapper ? await sealSecret(wrapper, JSON.stringify(upstream), aad(orgId)) : null;
    const set = {
      fixedIp: on,
      fixedIpStatus: upstream ? ("on" as const) : answer.status === "on" ? ("off" as const) : answer.status,
      fixedIpProxy: sealed,
      fixedIpRenewsAt: answer.renewsAt && upstream ? new Date(answer.renewsAt) : null,
    };
    await deps.db
      .insert(schema.organizationSettings)
      .values({ orgId, ...set })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set });
    cache.delete(orgId);
  }

  async function readUpstream(orgId: string): Promise<EgressUpstream | null> {
    const s = await settingsOf(orgId);
    if (!s.on || s.status !== "on" || !s.proxy) return null;
    try {
      return parseEgressUpstream(JSON.parse(await openSecret(deps.keyWrappers, s.proxy, aad(orgId))));
    } catch (error) {
      deps.log?.warn("fixed IP: its credentials didn't open", { orgId, error: String(error).slice(0, 200) });
      return null;
    }
  }

  /** The fixed IP's proxy for `orgId` now, or null (off, no credit, or this server has none). */
  function upstream(orgId: string): Promise<EgressUpstream | null> {
    if (!deps.media) return Promise.resolve(null);
    const hit = cache.get(orgId);
    if (hit && now() - hit.at < UPSTREAM_TTL_MS) return hit.upstream;
    const read = readUpstream(orgId).catch(() => null);
    cache.set(orgId, { at: now(), upstream: read });
    return read;
  }

  /** Tells the workspace's computers that chain to it (online, new enough) what their way out is now. */
  async function tellComputers(orgId: string) {
    const hub = deps.hub?.();
    if (!hub) return;
    const { machines } = schema;
    const rows = await deps.db
      .select({
        id: machines.id,
        kind: machines.kind,
        belongsToWorkspace: machines.belongsToWorkspace,
        egressShare: machines.egressShare,
      })
      .from(machines)
      .where(
        and(eq(machines.orgId, orgId), gte(machines.protocol, EGRESS_UPSTREAM_PROTOCOL), isNull(machines.deletedAt)),
      );
    await Promise.all(
      rows
        .filter(usesFixedIp)
        // The hub fills `upstream` itself on the socket's side (`machine-hub.ts`), so no row ever holds it.
        .map((m) =>
          hub.call(m.id, { op: "egress.upstream", upstream: null }, { timeoutMs: 5_000 }).catch(() => undefined),
        ),
    );
  }

  async function view(userId: string, orgId: string): Promise<FixedIpView> {
    const membership = await getMembership(deps.db, userId, orgId);
    if (!membership) throw new ForbiddenError();
    let s = await settingsOf(orgId);
    let monthlyCredits: number | null = null;
    if (deps.media && s.on) {
      // The wallet's word wins: a month it couldn't renew, an address it swapped.
      const answer = await deps.media.get(orgId).catch(() => null);
      if (answer) {
        monthlyCredits = answer.monthlyCredits;
        const changed =
          answer.status !== s.status ||
          (answer.renewsAt ?? null) !== (s.renewsAt?.toISOString() ?? null) ||
          (answer.status === "on" && !s.proxy);
        if (changed && (answer.status !== "off" || s.status === "on")) {
          const before = await upstream(orgId);
          await store(orgId, true, answer);
          const after = await upstream(orgId);
          if (JSON.stringify(before) !== JSON.stringify(after)) await tellComputers(orgId);
          s = await settingsOf(orgId);
        }
      }
    }
    return {
      // A server whose wallet was never reached has none to pay with (doug-0135 §7): nothing here until it answers.
      available: deps.media !== null && (s.on || (deps.walletKnown?.() ?? true)),
      on: s.on,
      status: deps.media ? s.status : "off",
      monthlyCredits: deps.media ? (monthlyCredits ?? MONTHLY_DEFAULT) : null,
      renewsAt: s.on && s.status === "on" ? (s.renewsAt?.toISOString() ?? null) : null,
      country: s.on && s.status === "on" ? "BR" : null,
      editable: can(membership, "configure"),
    };
  }

  /** Turns the fixed IP on (the wallet charges the first month) or off, for owners and administrators. */
  async function set(userId: string, orgId: string, on: boolean): Promise<FixedIpView> {
    await requirePermission(deps.db, userId, orgId, "configure");
    const media = deps.media;
    if (!media) throw new ValidationError("This server has no fixed IP", "fixed_ip.unavailable");
    let status: FixedIpStatus;
    if (on) {
      try {
        const answer = await media.on(orgId);
        await store(orgId, true, answer);
        status = answer.status === "on" ? "on" : answer.status;
      } catch (error) {
        if (!(error instanceof ZimMediaError) || (error.status !== 402 && error.status !== 409))
          throw walletDown(error);
        status = error.status === 402 ? "no_credit" : "none_available";
        await store(orgId, true, { status });
      }
    } else {
      await media.off(orgId).catch((error: unknown) => {
        throw walletDown(error);
      });
      await store(orgId, false, { status: "off" });
      status = "off";
    }
    await recordAudit(deps.db, {
      orgId,
      ...actingFor(userId),
      action: "fixed_ip.changed",
      target: { type: "fixed_ip", id: orgId },
      details: { on, status },
    });
    await tellComputers(orgId);
    return view(userId, orgId);
  }

  const walletDown = (error: unknown) => {
    deps.log?.warn("fixed IP: the wallet didn't answer", {
      status: error instanceof ZimMediaError ? error.status : null,
    });
    return new ValidationError("The credits service isn't answering now. Try again shortly.", "fixed_ip.unavailable");
  };

  /**
   * The fixed IP failed several connections in a row (a runner's `egress.upstream_failed`, or this server's reads): at
   * most every `REPLACE_EVERY_MS` the wallet swaps it for another address at no charge, and the computers are told.
   */
  async function failing(orgId: string): Promise<boolean> {
    const media = deps.media;
    if (!media || now() - (replacedAt.get(orgId) ?? Number.NEGATIVE_INFINITY) < REPLACE_EVERY_MS) return false;
    if (!(await upstream(orgId))) return false;
    replacedAt.set(orgId, now());
    try {
      const answer = await media.replace(orgId, "unreachable");
      await store(orgId, true, answer);
    } catch (error) {
      if (!(error instanceof ZimMediaError && error.status === 409)) {
        deps.log?.warn("fixed IP: the swap failed", {
          orgId,
          status: error instanceof ZimMediaError ? error.status : null,
        });
        return false;
      }
      // No other address now: the current one stays, and the next failures try again later.
      return false;
    }
    await tellComputers(orgId);
    return true;
  }

  return {
    upstream,
    view,
    set,
    failing,
    tellComputers,
    /** Forgets the cached credentials (tests). */
    forget: () => cache.clear(),
  };
}

export type FixedIp = ReturnType<typeof createFixedIp>;
