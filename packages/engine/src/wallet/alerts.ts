import { and, eq, isNotNull, isNull, or, schema } from "@talos/db";
import { adminsOf } from "../notification-producers";
import { type NotificationDeps, notify, resolveNotifications } from "../notifications";

const { walletAlerts } = schema;

/**
 * Under this many credits the wallet "runs low" (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-06): half of the
 * welcome credit, about two minutes and a half of the house voice (20 credits a minute) or a handful of images, so the
 * people who top up hear it while the services still answer.
 */
export const WALLET_LOW_CREDITS = 50;

export type WalletLevel = "ok" | "low" | "empty";

/** Where what the wallet can still spend stands: `empty` below one credit (what `ready` refuses), `low` below the line. */
export function walletLevel(spendable: number): WalletLevel {
  if (spendable < 1) return "empty";
  return spendable < WALLET_LOW_CREDITS ? "low" : "ok";
}

/** The notices' group keys: each crossing its own (the moment it was told), so a later crossing is told again. */
export const WALLET_CREDITS_GROUP = "wallet_credits:";
const groupOf = (level: "low" | "empty", at: Date) => `${WALLET_CREDITS_GROUP}${level}:${at.getTime()}`;

/**
 * Records where a workspace's wallet stands and tells who may top it up (`manage_billing`) once per crossing: `low`
 * once (never after `empty` was told), `empty` once, both cleared, and their notices done, when the balance is over
 * the line again. Each step is one conditional write, so processes at once tell it once. Answers what it told.
 */
export async function noteWalletLevel(
  deps: NotificationDeps,
  orgId: string,
  spendable: number,
): Promise<"low" | "empty" | "rearmed" | null> {
  const level = walletLevel(spendable);
  const now = deps.now?.() ?? new Date();
  if (level === "ok") {
    const [cleared] = await deps.db
      .update(walletAlerts)
      .set({ lowAt: null, emptyAt: null, updatedAt: now })
      .where(and(eq(walletAlerts.orgId, orgId), or(isNotNull(walletAlerts.lowAt), isNotNull(walletAlerts.emptyAt))))
      .returning({ orgId: walletAlerts.orgId });
    if (!cleared) return null;
    await resolveNotifications(deps, orgId, { groupKeyPrefix: WALLET_CREDITS_GROUP, kind: "wallet_credits" });
    return "rearmed";
  }
  const [claimed] =
    level === "low"
      ? await deps.db
          .insert(walletAlerts)
          .values({ orgId, lowAt: now, updatedAt: now })
          .onConflictDoUpdate({
            target: walletAlerts.orgId,
            set: { lowAt: now, updatedAt: now },
            setWhere: and(isNull(walletAlerts.lowAt), isNull(walletAlerts.emptyAt)),
          })
          .returning({ orgId: walletAlerts.orgId })
      : await deps.db
          .insert(walletAlerts)
          .values({ orgId, emptyAt: now, updatedAt: now })
          .onConflictDoUpdate({
            target: walletAlerts.orgId,
            set: { emptyAt: now, updatedAt: now },
            setWhere: isNull(walletAlerts.emptyAt),
          })
          .returning({ orgId: walletAlerts.orgId });
  if (!claimed) return null;
  // "Ran out" stands for "running low": one notice open about the wallet at a time.
  if (level === "empty")
    await resolveNotifications(deps, orgId, { groupKeyPrefix: `${WALLET_CREDITS_GROUP}low:`, kind: "wallet_credits" });
  await notify(deps, {
    orgId,
    userIds: await adminsOf(deps, orgId, "manage_billing"),
    kind: "wallet_credits",
    waiting: true,
    groupKey: groupOf(level, now),
    source: {},
    latest: { statusTo: level, credits: Math.max(0, Math.floor(spendable)) },
  });
  return level;
}

export interface WalletAlerts {
  /**
   * What the wallet can still spend, as a service just read it (`DougWallet.ready`). Never waits and never throws: the
   * level is remembered per workspace, so only a change reaches the database.
   */
  observe(orgId: string, spendable: number): void;
  /** Waits for what `observe` started (tests). */
  settled(): Promise<void>;
}

export function createWalletAlerts(
  deps: NotificationDeps & { log?: { warn(message: string, data?: Record<string, unknown>): void } },
): WalletAlerts {
  const seen = new Map<string, WalletLevel>();
  const running = new Map<string, Promise<void>>();
  return {
    observe(orgId, spendable) {
      const level = walletLevel(spendable);
      if (seen.get(orgId) === level) return;
      seen.set(orgId, level);
      const before = running.get(orgId) ?? Promise.resolve();
      const next = before
        .then(() => noteWalletLevel(deps, orgId, spendable))
        .then(
          () => undefined,
          (error) => {
            // Asked again on the next reading.
            if (seen.get(orgId) === level) seen.delete(orgId);
            deps.log?.warn("wallet alert failed", { orgId, error: String(error) });
          },
        )
        .finally(() => {
          if (running.get(orgId) === next) running.delete(orgId);
        });
      running.set(orgId, next);
    },
    async settled() {
      while (running.size > 0) await Promise.all([...running.values()]);
    },
  };
}
