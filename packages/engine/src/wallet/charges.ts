import { type ZimMedia, ZimMediaError } from "@talos/adapters";
import { and, type Database, type Executor, eq, isNull, lt, rowsOf, schema, sql } from "@talos/db";
import type { WalletServiceId } from "./services";

const { walletCharges, walletRelayHolds } = schema;

/**
 * Charges that never get lost and never slow a call (docs/adr/doug-0135-doug-wallet.md §6), on a server that reaches
 * the wallet service itself (`direct`). A metered call writes one `wallet_charges` row beside its answer, by its own
 * key, and returns; the workers' `walletCharges` tick sums the rows not yet sent per wallet and service into one
 * `POST …/usage`, whose idempotency key is the batch's id, written on its rows first, so a batch the wallet service
 * didn't take goes again with the same key and is never charged twice.
 */
export interface WalletCharges {
  /** One metered call to charge: one row; a repeated `key` is ignored. */
  charge(input: {
    wallet: string;
    service: WalletServiceId;
    costNanoUsd: number;
    key: string;
    calls?: number;
  }): Promise<void>;
  /**
   * What the wallet can still spend: its balance (read at most every 15 s) less what is owed or held against it, its
   * unsent calls' estimate, the relay's holds for AI calls running and its voice sessions not yet charged, and less
   * every charge taken after that balance was read, by this process or another (`wallet_charges` sent, reserve AI
   * charges and voice sessions charged, passthrough writes taken), so a balance and what is owed are read as of the
   * same moment. When the wallet service doesn't answer, the last balance it gave within ten minutes stands in; with
   * none, null: the balance isn't known, and nothing is served against it.
   */
  available(wallet: string): Promise<number | null>;
  /**
   * Whether `available` covers `credits` (default one). A wallet whose balance isn't known can't pay: the relay reads
   * that as an outage (§5), never as credit.
   */
  canPay(wallet: string, credits?: number): Promise<boolean>;
  /**
   * Decides a reservation against what the wallet can spend, one at a time per wallet (a transaction-scoped lock), so
   * calls at once never take the same credits: `decide` gets what is available now and writes its hold in `tx` (a
   * voice session's row, `hold`'s row). Null when the balance isn't known (`decide` isn't run).
   */
  reserve<T>(wallet: string, decide: (available: number, tx: Executor) => Promise<T>): Promise<T | null>;
  /**
   * Holds `credits` against the wallet for an AI call while it runs (`wallet_relay_holds`, by the call's id), when the
   * wallet can spend them: `held`, `short` (it can't; nothing held) or `unknown` (the balance isn't known).
   */
  hold(input: { id: string; wallet: string; credits: number; ttlMs: number }): Promise<"held" | "short" | "unknown">;
  /** A hold's credits changed (the call's real cost, kept until its charge is taken); `ttlMs` moves its expiry. */
  setHold(id: string, credits: number, ttlMs?: number): Promise<void>;
  /**
   * A hold's credits were taken at the wallet service where no row of this server records it (a generation or the
   * fixed IP through the relay's passthrough): from now it counts only against balances read before it was taken, and
   * it lasts as long as such a balance can still stand in (`BALANCE_STALE_MS`).
   */
  takeHold(id: string, credits: number): Promise<void>;
  /** A hold is over: its charge is written (or there was nothing to charge). */
  release(id: string): Promise<void>;
  /** An estimate of what a cost turns into, from the catalog's `usage` (the wallet service decides the real one). */
  creditsFor(costNanoUsd: number): Promise<number>;
  /**
   * The balance the wallet service just said (a charge's or a balance read's answer). `asked`: when the request that
   * answered it was sent (default now), the moment it is the balance of; `includes`: the ids of the charges it is known
   * to hold already (a `wallet_charges` batch, a reserve AI charge, a session, a taken hold), never counted against it
   * again.
   */
  noteBalance(wallet: string, balance: number, options?: { asked?: number; includes?: readonly string[] }): void;
  /** The wallet's balance changed where this server doesn't see it (a generation through the relay): read it again. */
  forgetBalance(wallet: string): void;
  /** The workers' tick: sends what is still to be charged. Never throws. */
  settle(): Promise<{ batches: number; credits: number }>;
}

/** The meter's defaults where the wallet service doesn't say (§3): 1,000 credits a dollar, 15% on top. */
export const WALLET_DEFAULT_PRICING = { creditsPerUsd: 1000, marginBps: 1500 } as const;

const BALANCE_TTL_MS = 15_000;
/** How old a balance may be to stand in while the wallet service doesn't answer (§5: never credit it didn't give). */
export const BALANCE_STALE_MS = 10 * 60_000;
/**
 * The margin between the moment a balance was read and the timestamps of charges taken elsewhere, which come from other
 * processes' clocks: a charge stamped up to this long before a balance was read is still counted against it. It errs
 * towards counting a charge twice for a moment (until the next read, 15 s), never towards not counting it.
 */
const CHARGE_CLOCK_MARGIN_MS = 5_000;
/** Charges a balance remembers it holds; older ones are past the clock margin and no longer counted anyway. */
const INCLUDES_KEPT = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRICING_TTL_MS = 10 * 60_000;
/** Batches one tick sends at most; the rest wait for the next. */
const BATCHES_PER_TICK = 200;

type Log = {
  info?(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
};

/**
 * A refusal the same batch would get again: a 4xx but 404 (no meter yet), 408 (timed out) and 429 (too many). 5xx,
 * those three and a network error go again with the same key.
 */
export const refusedForGood = (error: unknown): error is ZimMediaError =>
  error instanceof ZimMediaError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 404 &&
  error.status !== 408 &&
  error.status !== 429;

/** Credits a cost turns into at a price: `cost × creditsPerUsd × (1 + margin)`, unrounded. */
export const creditsAt = (costNanoUsd: number, pricing: { creditsPerUsd: number; marginBps: number }) =>
  (costNanoUsd / 1e9) * pricing.creditsPerUsd * (1 + pricing.marginBps / 10_000);

/** A wallet's balance as this process knows it (`balances` in `createWalletCharges`). */
interface Seen {
  balance: number;
  at: number;
  /** When it counts as read, for its freshness (`forgetBalance` moves it back). */
  noted: number;
  /** When this process really learned it. */
  learned: number;
  includes: readonly string[];
}

export function createWalletCharges(deps: {
  db: Database;
  media: Pick<ZimMedia, "balance" | "catalog" | "chargeUsage">;
  log?: Log;
  now?: () => number;
}): WalletCharges {
  const { db, media } = deps;
  const now = deps.now ?? Date.now;
  /**
   * Each wallet's last balance: `at`, when it was asked for (its moment); `noted`, its freshness; `includes`, the
   * charges known to be in it already.
   */
  const balances = new Map<string, Seen>();
  let pricing: { value: { creditsPerUsd: number; marginBps: number }; at: number } | null = null;
  // Said once per process: a wallet service without the meter yet keeps the rows for when it has it.
  let saidNoMeter = false;

  async function currentPricing() {
    if (pricing && now() - pricing.at < PRICING_TTL_MS) return pricing.value;
    const usage = await media
      .catalog()
      .then((c) => c.usage)
      .catch(() => undefined);
    const value = usage ?? pricing?.value ?? WALLET_DEFAULT_PRICING;
    pricing = { value, at: now() };
    return value;
  }

  const creditsFor = async (costNanoUsd: number) => creditsAt(costNanoUsd, await currentPricing());

  const note = (wallet: string, balance: number, asked: number, includes: readonly string[]) => {
    // A balance asked for after the last one was learned holds every charge that one held: they were taken before.
    const before = balances.get(wallet);
    const carried = before && before.learned <= asked ? before.includes : [];
    const ids = [...new Set([...carried, ...includes.filter((id) => UUID.test(id))])].slice(-INCLUDES_KEPT);
    const learned = now();
    balances.set(wallet, { balance, at: asked, noted: learned, learned, includes: ids });
  };

  async function balanceOf(wallet: string): Promise<Seen | null> {
    const seen = balances.get(wallet);
    if (seen && now() - seen.noted < BALANCE_TTL_MS) return seen;
    const asked = now();
    const read = await media.balance(wallet).catch(() => null);
    if (!read) return seen && now() - seen.noted < BALANCE_STALE_MS ? seen : null;
    note(wallet, read.balance, asked, []);
    return balances.get(wallet) ?? null;
  }

  /**
   * What is owed or held against a wallet as of the moment its balance was read, in credits: unsent calls (estimated),
   * AI holds running, uncharged sessions, and every charge taken after that moment (less the clock margin) that the
   * balance doesn't hold yet: `wallet_charges` batches sent, reserve AI charges and house voice sessions charged (a
   * GPT-Live session is charged through a `wallet_charges` row, counted there), holds taken at the wallet service. A charge taken on another process, which this one's cached balance can't know of, therefore
   * still counts until a balance read after it.
   */
  async function owedAndHeld(ex: Executor, wallet: string, seen: Seen): Promise<number> {
    const at = new Date(now()).toISOString();
    const since = new Date(seen.at - CHARGE_CLOCK_MARGIN_MS).toISOString();
    // The charges the balance holds already, as one parameter (an empty list matches nothing).
    const known = seen.includes.join(",");
    const [row] = rowsOf<{ cost: string; holds: string; sessions: string; taken: string }>(
      await ex.execute(sql`
      with known as (select string_to_array(${known}, ',')::uuid[] as ids)
      select
        (select coalesce(sum(cost_nano_usd), 0) from wallet_charges
          where wallet = ${wallet} and sent_at is null and failed_at is null)::text as cost,
        (select coalesce(sum(credits), 0) from wallet_relay_holds, known
          where wallet = ${wallet} and expires_at > ${at}::timestamptz
            and (taken_at is null or (taken_at > ${since}::timestamptz and not (id = any(known.ids)))))::text as holds,
        (select coalesce(sum(held_credits), 0) from wallet_relay_sessions
          where wallet = ${wallet} and charged_at is null)::text as sessions,
        (
          (select coalesce(sum(credits), 0) from (
            select distinct on (batch_id) coalesce(credits, 0) as credits from wallet_charges, known
            where wallet = ${wallet} and sent_at > ${since}::timestamptz
              and not coalesce(batch_id = any(known.ids), false)) batches)
          + (select coalesce(sum(coalesce(credits, 0)), 0) from wallet_relay_ai_charges, known
            where wallet = ${wallet} and charged_at > ${since}::timestamptz and not (id = any(known.ids)))
          + (select coalesce(sum(coalesce(credits, 0)), 0) from wallet_relay_sessions, known
            where wallet = ${wallet} and service = 'house-voice' and charged_at > ${since}::timestamptz
              and not (id = any(known.ids)))
        )::text as taken`),
    );
    return (
      (await creditsFor(Number(row?.cost ?? 0))) +
      Number(row?.holds ?? 0) +
      Number(row?.sessions ?? 0) +
      Number(row?.taken ?? 0)
    );
  }

  async function available(wallet: string): Promise<number | null> {
    const seen = await balanceOf(wallet);
    if (seen === null) return null;
    return seen.balance - (await owedAndHeld(db, wallet, seen));
  }

  async function reserve<T>(wallet: string, decide: (available: number, tx: Executor) => Promise<T>) {
    const seen = await balanceOf(wallet);
    if (seen === null) return null;
    return db.transaction(async (tx) => {
      // One reservation at a time per wallet, across processes: the next one reads this one's hold.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`wallet-hold:${wallet}`}))`);
      return decide(seen.balance - (await owedAndHeld(tx, wallet, seen)), tx);
    });
  }

  return {
    async charge(input) {
      await db
        .insert(walletCharges)
        .values({
          wallet: input.wallet,
          service: input.service,
          costNanoUsd: Math.max(0, Math.round(input.costNanoUsd)),
          calls: Math.max(1, Math.round(input.calls ?? 1)),
          key: input.key,
        })
        .onConflictDoNothing({ target: walletCharges.key });
    },

    available,

    async canPay(wallet, credits = 1) {
      const left = await available(wallet);
      return left !== null && left >= credits;
    },

    reserve,

    async hold(input) {
      const credits = Math.max(0, Math.ceil(input.credits));
      const result = await reserve(input.wallet, async (left, tx) => {
        if (left < Math.max(1, credits)) return "short" as const;
        await tx.insert(walletRelayHolds).values({
          id: input.id,
          wallet: input.wallet,
          credits,
          expiresAt: new Date(now() + input.ttlMs),
        });
        return "held" as const;
      });
      return result ?? "unknown";
    },

    async setHold(id, credits, ttlMs) {
      await db
        .update(walletRelayHolds)
        .set({
          credits: Math.max(0, Math.ceil(credits)),
          ...(ttlMs !== undefined ? { expiresAt: new Date(now() + ttlMs) } : {}),
        })
        .where(eq(walletRelayHolds.id, id));
    },

    async takeHold(id, credits) {
      await db
        .update(walletRelayHolds)
        .set({
          credits: Math.max(0, Math.ceil(credits)),
          takenAt: new Date(now()),
          // A balance read before it was taken stands in for at most this long; past it the hold matters to nobody.
          expiresAt: new Date(now() + BALANCE_STALE_MS + CHARGE_CLOCK_MARGIN_MS),
        })
        .where(eq(walletRelayHolds.id, id));
    },

    async release(id) {
      await db.delete(walletRelayHolds).where(eq(walletRelayHolds.id, id));
    },

    creditsFor,

    noteBalance(wallet, balance, options) {
      note(wallet, balance, options?.asked ?? now(), options?.includes ?? []);
    },

    forgetBalance(wallet) {
      // Kept as a stale stand-in for an outage, never as the fresh balance.
      const seen = balances.get(wallet);
      if (seen) balances.set(wallet, { ...seen, noted: Math.min(seen.noted, now() - BALANCE_TTL_MS) });
    },

    async settle() {
      let sentBatches = 0;
      let charged = 0;
      try {
        // Holds a crash left behind count for nothing once they expired; gone a day later.
        await db.delete(walletRelayHolds).where(lt(walletRelayHolds.expiresAt, new Date(now() - 86_400_000)));
        // Each wallet and service's rows not yet in a batch get one, in one statement: a row written meanwhile waits
        // for the next tick, and two ticks at once never put a row in two batches.
        await db.execute(sql`
          update wallet_charges w set batch_id = g.batch
          from (
            select wallet, service, gen_random_uuid() as batch from wallet_charges
            where batch_id is null and sent_at is null and failed_at is null
            group by wallet, service
          ) g
          where w.wallet = g.wallet and w.service = g.service and w.batch_id is null and w.sent_at is null
            and w.failed_at is null`);
        // Batches already sent this tick, per wallet: one sent later answers a balance that holds them all.
        const sentHere = new Map<string, string[]>();
        const batches = await db
          .select({
            batchId: walletCharges.batchId,
            wallet: walletCharges.wallet,
            service: walletCharges.service,
            cost: sql<string>`sum(${walletCharges.costNanoUsd})`,
            calls: sql<string>`sum(${walletCharges.calls})`,
          })
          .from(walletCharges)
          .where(
            and(
              isNull(walletCharges.sentAt),
              isNull(walletCharges.failedAt),
              sql`${walletCharges.batchId} is not null`,
            ),
          )
          .groupBy(walletCharges.batchId, walletCharges.wallet, walletCharges.service)
          .orderBy(sql`min(${walletCharges.createdAt})`)
          .limit(BATCHES_PER_TICK);
        for (const batch of batches) {
          const batchId = batch.batchId as string;
          try {
            const asked = now();
            const result = await media.chargeUsage(batch.wallet, {
              idempotencyKey: batchId,
              service: batch.service,
              costNanoUsd: Number(batch.cost),
              calls: Number(batch.calls),
            });
            await db
              .update(walletCharges)
              .set({ sentAt: new Date(now()), credits: result.credits })
              .where(eq(walletCharges.batchId, batchId));
            const held = [...(sentHere.get(batch.wallet) ?? []), batchId];
            sentHere.set(batch.wallet, held);
            note(batch.wallet, result.balance, asked, held);
            sentBatches++;
            charged += result.credits;
          } catch (error) {
            if (error instanceof ZimMediaError && error.status === 404) {
              if (!saidNoMeter) {
                saidNoMeter = true;
                deps.log?.warn("Doug Wallet: the wallet service has no usage meter yet; charges wait for it", {
                  batches: batches.length,
                });
              }
              break;
            }
            if (refusedForGood(error)) {
              // Sent again it would be refused again, every tick, ahead of the batches behind it: parked, out of
              // the ticks and of what the wallet owes.
              await db
                .update(walletCharges)
                .set({ failedAt: new Date(now()) })
                .where(eq(walletCharges.batchId, batchId));
              deps.log?.warn("Doug Wallet: the wallet service refused a batch of charges; it is parked", {
                service: batch.service,
                status: error.status,
                error: error.message,
              });
              continue;
            }
            deps.log?.warn("Doug Wallet: a batch of charges wasn't taken; it goes again with the same key", {
              service: batch.service,
              error: error instanceof Error ? error.message : String(error),
            });
            // The wallet service is down: the rest wait for the next tick.
            if (!(error instanceof ZimMediaError) || error.status >= 500) break;
          }
        }
      } catch (error) {
        deps.log?.warn("Doug Wallet: charging failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return { batches: sentBatches, credits: charged };
    },
  };
}
