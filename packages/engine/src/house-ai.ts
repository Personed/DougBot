import type { WalletRelayClient, ZimMedia } from "@talos/adapters";
import { and, type Executor, eq, isNull, schema, sql } from "@talos/db";
import type { Agent } from "./agents";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { ForbiddenError, ValidationError } from "./errors";
import { can, getMembership, requirePermission } from "./organizations";
import { monthStartUtc } from "./usage";
import { refusedForGood } from "./wallet/charges";

/**
 * The house AI (docs/adr/doug-0047-house-ai.md): the last stand-in of the Doug and the WhatsApp agent, after every AI
 * the workspace has (the agent's own, the person's stand-in accounts, the workspace's API key) failed. DeepSeek Flash on
 * this server's key (`HOUSE_AI_DEEPSEEK_KEY`), through the Model Gateway like any API call (budget first, usage
 * recorded), paid by the workspace in Zim Mídia credits by the token. Off until an owner or admin turns it on; it
 * stops at the workspace's monthly limit and when the wallet is empty.
 */
export type HouseAi = HouseAiCommon &
  (
    | {
        /** This server's DeepSeek key (`HOUSE_AI_DEEPSEEK_KEY`): it reaches the wallet service itself and charges. */
        apiKey: string;
        relay?: undefined;
      }
    | {
        apiKey?: undefined;
        /**
         * A server that reaches the wallet through TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §8.5): its
         * calls go to the relay, which answers with its own key and charges; this server never charges.
         */
        relay: HouseAiRelay;
      }
  );

interface HouseAiCommon {
  /** The wallet: its balance, its price list (`catalog`), and, where this server reaches it itself, its charges. */
  media: Pick<ZimMedia, "balance" | "chargeAi"> & Partial<Pick<ZimMedia, "catalog">>;
  /** Doug Wallet's switch for the reserve AI (`organization_settings.wallet_off`); absent: always on. */
  walletOn?(orgId: string): Promise<boolean>;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

/** The reserve AI through TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §8.5). */
export interface HouseAiRelay {
  /** Whether the relay serves the reserve AI now (it lists `house-ai`). */
  served(): Promise<boolean>;
  /** The relay's address for a workspace's calls, as DeepSeek's Anthropic-style base: `…/ai/house/<orgId>`. */
  baseURL(orgId: string): string;
  /** The installation's credentials at the relay, sent as the call's API key. */
  key(): Promise<string>;
}

/**
 * How a model call reaches TALOS's wallet relay in its provider's own shape (docs/adr/doug-0135-doug-wallet.md §8.5):
 * the relay's address for a service and workspace, as the provider adapter's base, and the installation's credentials
 * as the adapter's API key (the relay takes them as `x-api-key` or a bearer). Registers at the relay on first use.
 */
export function walletRelayModelAccess(relay: Pick<WalletRelayClient, "url" | "socket">) {
  return {
    baseURL: (service: "house" | "navigator", orgId: string) => `${relay.url}/ai/${service}/${orgId}`,
    async key(): Promise<string> {
      const { headers } = await relay.socket("ai", { org: "" });
      return (headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    },
  };
}

/** Whether this server has the reserve AI now: its own key, or a relay that serves it. */
export async function houseAiServed(house: HouseAi | null | undefined): Promise<boolean> {
  if (!house) return false;
  return house.relay ? house.relay.served().catch(() => false) : true;
}

/**
 * What an agent's `credentialId` says to think on the house AI's key: never a stored credential's id (those are uuids),
 * read only by the Model Gateway (`resolveKey`, `hasModelCredential`).
 */
export const HOUSE_AI_CREDENTIAL = "house";
export const HOUSE_AI_MODEL = "deepseek-flash";
/** What the line under the reply calls it when no language is known ("Answered with …", `postStandInLine`); the apps say it in the reader's words (`houseAi.via`). */
export const HOUSE_AI_LABEL = "TALOS's reserve AI";

/** The agent as the house AI thinks for it: the API brain, the house model, the house key. */
export const houseThinker = <T extends Agent>(agent: T): T => ({
  ...agent,
  brain: "model",
  model: HOUSE_AI_MODEL,
  credentialId: HOUSE_AI_CREDENTIAL,
  brainAccountId: null,
  brainAccountLentBy: null,
});

export const onHouseAi = (agent: Pick<Agent, "credentialId">) => agent.credentialId === HOUSE_AI_CREDENTIAL;

/**
 * Whether the house AI may answer here now: `unconfigured` (this server has none), `off` (the workspace didn't turn it
 * on), `limit` (the month's credits reached the workspace's limit), `empty` (the wallet has no credits), `ready`.
 */
export type HouseAiState = "unconfigured" | "off" | "limit" | "empty" | "ready";

/** The wallet's balance, read at most once a minute per workspace (a charge sets it right away). */
const BALANCE_TTL_MS = 60_000;
const balances = new Map<string, { balance: number; at: number }>();

async function walletBalance(house: HouseAi, orgId: string): Promise<number | null> {
  const seen = balances.get(orgId);
  if (seen && Date.now() - seen.at < BALANCE_TTL_MS) return seen.balance;
  const read = await house.media.balance(orgId).catch(() => null);
  if (!read) return null;
  balances.set(orgId, { balance: read.balance, at: Date.now() });
  return read.balance;
}

/** Forgets the wallets' balances (tests). */
export const forgetHouseBalances = () => balances.clear();

async function settingsOf(db: Executor, orgId: string) {
  const [row] = await db
    .select({ on: schema.organizationSettings.houseAi, monthly: schema.organizationSettings.houseAiMonthlyCredits })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  return { on: row?.on ?? false, monthly: row?.monthly ?? null };
}

/** Credits the house AI took here this month. */
export async function houseSpentThisMonth(db: Executor, orgId: string, now = new Date()): Promise<number> {
  const { houseAiUses } = schema;
  const [row] = await db
    .select({ credits: sql<number>`coalesce(sum(${houseAiUses.credits}), 0)::int` })
    .from(houseAiUses)
    .where(
      and(
        eq(houseAiUses.orgId, orgId),
        sql`${houseAiUses.createdAt} >= ${monthStartUtc(now).toISOString()}::timestamptz`,
      ),
    );
  return Number(row?.credits ?? 0);
}

export async function houseAiState(db: Executor, house: HouseAi | null | undefined, orgId: string) {
  if (!house || !(await houseAiServed(house))) return "unconfigured" as const;
  const settings = await settingsOf(db, orgId);
  if (!settings.on) return "off" as const;
  // Doug Wallet's own switch for it (docs/adr/doug-0135-doug-wallet.md §9) stops it too.
  if (house.walletOn && !(await house.walletOn(orgId).catch(() => true))) return "off" as const;
  if (settings.monthly !== null && (await houseSpentThisMonth(db, orgId)) >= settings.monthly) return "limit" as const;
  // A wallet that doesn't answer now isn't known to be empty: the call goes, and its charge is retried.
  const balance = await walletBalance(house, orgId);
  if (balance !== null && balance <= 0) return "empty" as const;
  return "ready" as const;
}

/** What one house AI call is charged by: its usage row (the wallet's idempotency key) and its tokens. */
export interface HouseAiCall {
  orgId: string;
  agentId: string | null;
  usageRecordId: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

/** The reserve AI's list price, in credits per million tokens (the wallet service's catalog), or null. */
async function listPrice(media: HouseAi["media"]) {
  const catalog = await media.catalog?.().catch(() => null);
  return catalog?.ai?.[HOUSE_AI_MODEL]?.creditsPerMillionTokens ?? null;
}

/**
 * A server on TALOS's wallet relay never charges (docs/adr/doug-0135-doug-wallet.md §8.5): the relay charged the
 * call. Its row still counts toward the workspace's monthly limit, with the credits the price list says for the
 * month's tokens, as the wallet service prices them: whole credits, the fraction carried to the next call, so the
 * month's sum is what its tokens cost. A row stays unpriced (`chargedAt` null) while the price list can't be read, and
 * `settleHouseAiCharges` prices it later.
 */
async function priceRelayed(db: Executor, house: HouseAi, id: string, orgId: string): Promise<number | null> {
  const price = await listPrice(house.media);
  if (!price) return null;
  const { houseAiUses } = schema;
  const [month] = await db
    .select({
      input: sql<string>`coalesce(sum(${houseAiUses.inputTokens}), 0)`,
      cached: sql<string>`coalesce(sum(${houseAiUses.cachedInputTokens}), 0)`,
      output: sql<string>`coalesce(sum(${houseAiUses.outputTokens}), 0)`,
      credits: sql<string>`coalesce(sum(${houseAiUses.credits}) filter (where ${houseAiUses.id} <> ${id}), 0)`,
    })
    .from(houseAiUses)
    .where(
      and(
        eq(houseAiUses.orgId, orgId),
        sql`${houseAiUses.createdAt} >= ${monthStartUtc(new Date()).toISOString()}::timestamptz`,
        sql`(${houseAiUses.chargedAt} is not null or ${houseAiUses.id} = ${id})`,
      ),
    );
  const exact =
    (Number(month?.input ?? 0) * price.input +
      Number(month?.cached ?? 0) * price.cachedInput +
      Number(month?.output ?? 0) * price.output) /
    1_000_000;
  const credits = Math.max(0, Math.floor(exact) - Number(month?.credits ?? 0));
  await db.update(schema.houseAiUses).set({ credits, chargedAt: new Date() }).where(eq(schema.houseAiUses.id, id));
  return credits;
}

/** One try at the wallet; the row says what it took. Throws what the wallet said. */
async function chargeOnce(db: Executor, house: HouseAi, call: HouseAiCall): Promise<number> {
  const charged = await house.media.chargeAi(call.orgId, {
    idempotencyKey: call.usageRecordId,
    model: HOUSE_AI_MODEL,
    // A cache write is priced as input, as DeepSeek bills it.
    inputTokens: call.inputTokens + call.cacheWriteTokens,
    cachedInputTokens: call.cacheReadTokens,
    outputTokens: call.outputTokens,
  });
  balances.set(call.orgId, { balance: charged.balance, at: Date.now() });
  await db
    .update(schema.houseAiUses)
    .set({ credits: charged.credits, chargedAt: new Date() })
    .where(eq(schema.houseAiUses.id, call.usageRecordId));
  return charged.credits;
}

/**
 * Charges one house AI call to the wallet, by its usage row (the wallet's idempotency key): the row of the call first,
 * with its tokens, then the wallet, tried three times like the house voice's sessions (`settleHouse` in
 * `live-voice.ts`). A call the wallet still didn't take is charged later by `settleHouseAiCharges`. Never throws.
 */
export async function chargeHouseAi(db: Executor, house: HouseAi, call: HouseAiCall): Promise<number | null> {
  await db
    .insert(schema.houseAiUses)
    .values({
      id: call.usageRecordId,
      orgId: call.orgId,
      agentId: call.agentId,
      model: HOUSE_AI_MODEL,
      inputTokens: call.inputTokens + call.cacheWriteTokens,
      cachedInputTokens: call.cacheReadTokens,
      outputTokens: call.outputTokens,
    })
    .onConflictDoNothing();
  if (house.relay) return priceRelayed(db, house, call.usageRecordId, call.orgId).catch(() => null);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, attempt * 2000));
    try {
      return await chargeOnce(db, house, call);
    } catch (error) {
      house.log?.warn("house AI: the wallet didn't take a call", {
        usageRecordId: call.usageRecordId,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return null;
}

/** How long a call waits before the sweep charges it (its own tries come first), and how far back it looks. */
const SETTLE_AFTER_MS = 5 * 60_000;
const SETTLE_WITHIN_MS = 30 * 24 * 3600_000;

/**
 * The house AI's calls the wallet didn't take when they were made (the Zim Mídia service was down): charged again by
 * their usage row, which the wallet charges once, so a call is never free and never paid twice. Returns how many it
 * charged now; one try each, the next sweep tries again.
 */
export async function settleHouseAiCharges(db: Executor, house: HouseAi, now = new Date(), limit = 200) {
  const { houseAiUses } = schema;
  // A server on the wallet relay has nothing to send: it only prices the rows it couldn't price then.
  if (house.relay) return priceUnpriced(db, house, limit);
  // The relay's own calls for other installations, on the server that runs it.
  const relayed = await settleRelayHouseAiCharges(db, house.media, now, limit, house.log);
  const owed = await db
    .select()
    .from(houseAiUses)
    .where(
      and(
        isNull(houseAiUses.chargedAt),
        sql`${houseAiUses.createdAt} < ${new Date(now.getTime() - SETTLE_AFTER_MS).toISOString()}::timestamptz`,
        sql`${houseAiUses.createdAt} > ${new Date(now.getTime() - SETTLE_WITHIN_MS).toISOString()}::timestamptz`,
      ),
    )
    .orderBy(houseAiUses.createdAt)
    .limit(limit);
  let charged = 0;
  for (const row of owed) {
    try {
      await chargeOnce(db, house, {
        orgId: row.orgId,
        agentId: row.agentId,
        usageRecordId: row.id,
        inputTokens: row.inputTokens,
        cacheReadTokens: row.cachedInputTokens,
        cacheWriteTokens: 0,
        outputTokens: row.outputTokens,
      });
      charged++;
    } catch (error) {
      house.log?.warn("house AI: the wallet still didn't take a call", {
        usageRecordId: row.id,
        error: error instanceof Error ? error.message : String(error),
      });
      // The wallet is down: the rest wait for the next sweep.
      if (!(error instanceof Error && "status" in error && (error as { status: number }).status === 402)) break;
    }
  }
  return charged + relayed;
}

async function priceUnpriced(db: Executor, house: HouseAi, limit: number) {
  const { houseAiUses } = schema;
  const owed = await db
    .select({ id: houseAiUses.id, orgId: houseAiUses.orgId })
    .from(houseAiUses)
    .where(
      and(
        isNull(houseAiUses.chargedAt),
        sql`${houseAiUses.createdAt} >= ${monthStartUtc(new Date()).toISOString()}::timestamptz`,
      ),
    )
    .orderBy(houseAiUses.createdAt)
    .limit(limit);
  let priced = 0;
  for (const row of owed) {
    if ((await priceRelayed(db, house, row.id, row.orgId).catch(() => null)) === null) break;
    priced++;
  }
  return priced;
}

/** One reserve AI call the wallet relay served (docs/adr/doug-0135-doug-wallet.md §8.5), by its tokens. */
export interface RelayHouseAiCall {
  /** The call's own key: the wallet's idempotency key. */
  id: string;
  /** The installation's workspace's wallet (`relayWalletKey`). */
  wallet: string;
  /** Prompt tokens as DeepSeek bills them: a cache write as input. */
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

async function chargeRelayOnce(db: Executor, media: Pick<ZimMedia, "chargeAi">, call: RelayHouseAiCall) {
  const charged = await media.chargeAi(call.wallet, {
    idempotencyKey: call.id,
    model: HOUSE_AI_MODEL,
    inputTokens: call.inputTokens,
    cachedInputTokens: call.cachedInputTokens,
    outputTokens: call.outputTokens,
  });
  // Taken: the row says so and its hold at the relay (the call's id, docs/adr/doug-0135-doug-wallet.md §6) ends, in one
  // statement, so the charge is never counted both as held and as taken after a balance read, nor as neither.
  await db.execute(sql`
    with taken as (
      update wallet_relay_ai_charges set credits = ${charged.credits}, charged_at = ${new Date().toISOString()}::timestamptz
      where id = ${call.id} returning id)
    delete from wallet_relay_holds where id in (select id from taken)`);
  return charged;
}

/**
 * Charges a reserve AI call the wallet relay served to the installation's workspace's wallet, at the reserve AI's list
 * price, as a direct server charges its own (`chargeHouseAi`): the call's row first, then one try at the wallet; a call
 * the wallet didn't take is charged later by `settleHouseAiCharges`, by the same key. Never throws. Returns the
 * wallet's answer when it took the charge (its hold is gone); `owed` when the row is written and waits for a later
 * sweep (the caller keeps a hold of what it cost until then); null when there is no row: the call reported no tokens,
 * or its row couldn't be written, and nothing will ever take it, so nothing should hold for it.
 */
export async function chargeRelayHouseAi(
  db: Executor,
  media: Pick<ZimMedia, "chargeAi">,
  call: RelayHouseAiCall,
  log?: HouseAi["log"],
): Promise<MediaChargeLike | "owed" | null> {
  const tokens = {
    inputTokens: Math.max(0, Math.round(call.inputTokens)),
    cachedInputTokens: Math.max(0, Math.round(call.cachedInputTokens)),
    outputTokens: Math.max(0, Math.round(call.outputTokens)),
  };
  if (!tokens.inputTokens && !tokens.cachedInputTokens && !tokens.outputTokens) return null;
  try {
    await db
      .insert(schema.walletRelayAiCharges)
      .values({ id: call.id, wallet: call.wallet, model: HOUSE_AI_MODEL, ...tokens })
      .onConflictDoNothing();
  } catch (error) {
    log?.warn("wallet relay: a reserve AI call's charge couldn't be written; it is lost", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  try {
    return await chargeRelayOnce(db, media, { ...call, ...tokens });
  } catch (error) {
    log?.warn("wallet relay: the wallet didn't take a reserve AI call; it goes again later", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "owed";
  }
}

type MediaChargeLike = Awaited<ReturnType<ZimMedia["chargeAi"]>>;

/**
 * The wallet relay's reserve AI calls its wallet service didn't take when they were made, charged by their key. One the
 * wallet service refused for good (a 4xx but 404, 408 and 429, the rule of `wallet_charges`' batches, §6) is parked
 * (`failed_at`) and logged, and its hold released in the same step: sent again it would be refused again, every sweep
 * for a month, and its hold would keep a paying workspace's credits locked for a charge nobody will take.
 */
export async function settleRelayHouseAiCharges(
  db: Executor,
  media: Pick<ZimMedia, "chargeAi">,
  now = new Date(),
  limit = 200,
  log?: HouseAi["log"],
) {
  const { walletRelayAiCharges } = schema;
  const owed = await db
    .select()
    .from(walletRelayAiCharges)
    .where(
      and(
        isNull(walletRelayAiCharges.chargedAt),
        isNull(walletRelayAiCharges.failedAt),
        sql`${walletRelayAiCharges.createdAt} < ${new Date(now.getTime() - SETTLE_AFTER_MS).toISOString()}::timestamptz`,
        sql`${walletRelayAiCharges.createdAt} > ${new Date(now.getTime() - SETTLE_WITHIN_MS).toISOString()}::timestamptz`,
      ),
    )
    .orderBy(walletRelayAiCharges.createdAt)
    .limit(limit);
  let charged = 0;
  for (const row of owed) {
    try {
      await chargeRelayOnce(db, media, row);
      charged++;
    } catch (error) {
      if (refusedForGood(error)) {
        // Parked and its hold let go in one statement: nobody will take this charge, so no credits stay locked for it.
        await db.execute(sql`
          with parked as (
            update wallet_relay_ai_charges set failed_at = ${now.toISOString()}::timestamptz
            where id = ${row.id} returning id)
          delete from wallet_relay_holds where id in (select id from parked)`);
        log?.warn("Doug Wallet: the wallet service refused a batch of charges; it is parked", {
          service: "house-ai",
          status: error.status,
          error: error.message,
        });
        continue;
      }
      // The wallet service is down: the rest wait for the next sweep. Any other refusal moves on.
      if (!(error instanceof Error && "status" in error && (error as { status: number }).status < 500)) break;
    }
  }
  return charged;
}

export interface HouseAiView {
  /** This server has the house AI. */
  available: boolean;
  on: boolean;
  /** The most credits it may spend in a month here; null: no limit but the wallet. */
  monthlyCredits: number | null;
  spentThisMonth: number;
  /** The wallet's credits now; null when it didn't answer or the server has no house AI. */
  balance: number | null;
  state: HouseAiState;
  /** The person may turn it on and off and set its limit (`configure`). */
  editable: boolean;
}

export async function houseAiView(
  db: Executor,
  house: HouseAi | null | undefined,
  userId: string,
  orgId: string,
): Promise<HouseAiView> {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  const [settings, spentThisMonth, state, served] = await Promise.all([
    settingsOf(db, orgId),
    houseSpentThisMonth(db, orgId),
    houseAiState(db, house, orgId),
    houseAiServed(house),
  ]);
  return {
    available: served,
    on: settings.on,
    monthlyCredits: settings.monthly,
    spentThisMonth,
    balance: house && served ? await walletBalance(house, orgId) : null,
    state,
    editable: can(membership, "configure"),
  };
}

/** Turns the house AI on or off here and sets its monthly limit (`configure`). */
export async function setHouseAi(
  db: Executor,
  house: HouseAi | null | undefined,
  userId: string,
  orgId: string,
  change: { on?: boolean; monthlyCredits?: number | null },
): Promise<HouseAiView> {
  await requirePermission(db, userId, orgId, "configure");
  if (change.on && !(await houseAiServed(house)))
    throw new ValidationError("This server has no house AI", "house_ai.unavailable");
  const set = {
    ...(change.on !== undefined ? { houseAi: change.on } : {}),
    ...(change.monthlyCredits !== undefined ? { houseAiMonthlyCredits: change.monthlyCredits } : {}),
  };
  if (Object.keys(set).length) {
    await db
      .insert(schema.organizationSettings)
      .values({ orgId, ...set })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set });
    await recordAudit(db, {
      orgId,
      ...actingFor(userId),
      action: "house_ai.changed",
      target: { type: "house_ai", id: orgId },
      details: {
        ...(change.on !== undefined ? { on: change.on } : {}),
        ...(change.monthlyCredits !== undefined ? { monthlyCredits: change.monthlyCredits } : {}),
      },
    });
  }
  return houseAiView(db, house, userId, orgId);
}
