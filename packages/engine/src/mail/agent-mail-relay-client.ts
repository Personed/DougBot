import {
  type AgentMailAdapter,
  type AgentMailRelayClient,
  type AgentMailRelayCredentials,
  AgentMailRelayError,
  type AgentMailRelayInfo,
  AgentMailRelayUnreachableError,
  type BlobStore,
  createAgentMailRelaySender,
  type KeyWrapper,
} from "@talos/adapters";
import { and, type Database, eq, isNull, schema } from "@talos/db";
import { openSecret, type SealedSecret, SealedValueError, sealSecret } from "../crypto";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { AGENT_MAIL_VIA, createAgentMailConnector, storeAgentMailMessage } from "./agent-mailbox";

const { instanceAgentMailRelay, mailAccounts } = schema;

const SECRET_AAD = "instance-agent-mail-relay";

/**
 * This installation's identity at DougBot's mail relay (docs/adr/doug-0134-agent-mailbox.md, addendum 2026-12-11), in
 * the `instance_agent_mail_relay` row (id 1), the secret sealed with the installation's key as the connector relay's
 * is. Credentials from another relay (`url` changed) or that can never open read as none, so the client registers
 * again; a key service that doesn't answer now is an error to retry. The relay's last info (its domain, whether it
 * sends) is kept beside them, so a server that boots offline still shows the mailboxes it has.
 */
export function agentMailRelayCredentials(
  db: Database,
  wrappers: () => KeyWrapper[],
  url: string,
): AgentMailRelayCredentials {
  return {
    async get() {
      const [row] = await db.select().from(instanceAgentMailRelay).where(eq(instanceAgentMailRelay.id, 1)).limit(1);
      if (!row || row.relayUrl !== url) return null;
      let sealed: SealedSecret;
      try {
        sealed = JSON.parse(row.secret) as SealedSecret;
      } catch {
        return null;
      }
      if (!wrappers().some((w) => w.id === sealed.kekId)) return null;
      let secret: string;
      try {
        secret = await openSecret(wrappers(), sealed, SECRET_AAD);
      } catch (error) {
        if (error instanceof SealedValueError) return null;
        throw error;
      }
      return { instanceId: row.instanceId, secret, info: row.domain ? { domain: row.domain, sends: row.sends } : null };
    },
    async save(identity) {
      const [sealer] = wrappers();
      if (!sealer) throw new Error("no key wrapper to seal the mail relay's secret");
      const values = {
        relayUrl: url,
        instanceId: identity.instanceId,
        secret: JSON.stringify(await sealSecret(sealer, identity.secret, SECRET_AAD)),
        domain: "",
        sends: false,
        updatedAt: new Date(),
      };
      await db
        .insert(instanceAgentMailRelay)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: instanceAgentMailRelay.id, set: values });
    },
    async saveInfo(info) {
      await db
        .update(instanceAgentMailRelay)
        .set({ domain: info.domain, sends: info.sends, updatedAt: new Date() })
        .where(and(eq(instanceAgentMailRelay.id, 1), eq(instanceAgentMailRelay.relayUrl, url)));
    },
    async clear() {
      await db.delete(instanceAgentMailRelay).where(eq(instanceAgentMailRelay.id, 1));
    },
  };
}

/** The relay's info is asked again past this; until then the last answer stands. */
const FRESH_MS = 10 * 60_000;
/** After the relay didn't answer, it is asked again only past this (a view never waits on a dead relay twice). */
const RETRY_MS = 30_000;
/** One sync takes at most this many pages of this many messages. */
const SYNC_ROUNDS = 10;
const SYNC_PAGE = 20;
/** A message that fails to be kept this many times is let go at the relay, so it never holds the queue. */
const GIVE_UP_AFTER = 5;

/** A relay refusal in the words the app knows (`agent_mail.*`); the relay out of reach stays as such. */
function relayRefusal(error: unknown): never {
  if (error instanceof AgentMailRelayError) {
    if (error.code === "address_taken")
      throw new ConflictError("That address is taken", "agent_mail.address_taken", {
        ...(typeof error.params.address === "string" ? { address: error.params.address } : {}),
      });
    if (error.code === "address_limit")
      throw new ConflictError("This server holds as many addresses as it may", "agent_mail.address_limit");
    if (error.code === "workspace_taken")
      throw new ConflictError("No free address for this workspace's name", "agent_mail.address_taken");
    if (error.status === 403)
      throw new ForbiddenError("DougBot's mail relay has turned this server away", "agent_mail.relay_blocked");
    if (error.status === 400) throw new ValidationError(error.message, "agent_mail.invalid_address");
    if (error.status === 429 || error.status >= 500) throw new AgentMailRelayUnreachableError(error.message);
  }
  throw error;
}

export interface RelayedAgentMailDeps {
  db: Database;
  /** The platform's blob store: raw sources, as with a domain of its own. */
  blobs: BlobStore;
  client: AgentMailRelayClient;
  /** The clock (tests). */
  now?: () => number;
}

/** What a sync did: messages listed, kept here, routines they set off, and the ones that failed this time. */
export interface AgentMailRelaySync {
  pulled: number;
  stored: number;
  fired: number;
  failed: number;
}

/**
 * `MailAdapters.agentMail` on DougBot's mail relay: the same mailboxes, tools and routines as with a domain of one's own,
 * at the relay's domain. Addresses are claimed there before they are kept here and let go there when they go; the mail
 * waiting there is taken by the workers' tick (`syncInbox`) and kept here like the Worker's (`storeAgentMailMessage`);
 * replies go out through the relay. Until the relay has answered once, mailboxes read as off (`ready`).
 */
export function createRelayedAgentMailAdapter(deps: RelayedAgentMailDeps): AgentMailAdapter & {
  syncInbox(input?: { waitSeconds?: number }): Promise<AgentMailRelaySync>;
  reconcile(): Promise<{ released: string[]; claimed: string[]; conflicts: string[] }>;
} {
  const { db, blobs, client } = deps;
  const clock = deps.now ?? Date.now;
  let info: AgentMailRelayInfo | null = null;
  let loaded = false;
  let checkedAt = 0;
  let failedAt = 0;
  let asking: Promise<boolean> | null = null;
  const attempts = new Map<string, number>();

  async function ready(): Promise<boolean> {
    if (!loaded) {
      info = await client.cachedInfo().catch(() => null);
      loaded = true;
    }
    const now = clock();
    if (info && checkedAt && now - checkedAt < FRESH_MS) return true;
    if (failedAt && now - failedAt < RETRY_MS) return info !== null;
    asking ??= client
      .info()
      .then((answer) => {
        info = answer;
        checkedAt = clock();
        failedAt = 0;
        return true;
      })
      .catch(() => {
        failedAt = clock();
        return info !== null;
      })
      .finally(() => {
        asking = null;
      });
    return asking;
  }

  const sender = createAgentMailRelaySender(client, () => info?.sends === true);

  return {
    mode: "relay",
    get domain() {
      return info?.domain ?? "";
    },
    secret: "",
    get sends() {
      return info?.sends === true;
    },
    blobs,
    connector: createAgentMailConnector({ db, blobs, email: sender, domain: "" }),
    ready,
    async claimWorkspace(orgId, input) {
      try {
        const out = await client.claimWorkspace({ orgId, ...input });
        return out.workspacePart;
      } catch (error) {
        return relayRefusal(error);
      }
    },
    async claimAddress(orgId, address) {
      try {
        const out = await client.claimAddress({ orgId, address });
        return { created: out.created };
      } catch (error) {
        return relayRefusal(error);
      }
    },
    async releaseAddress(address) {
      await client.releaseAddress(address);
    },
    async syncInbox(input: { waitSeconds?: number } = {}) {
      const totals: AgentMailRelaySync = { pulled: 0, stored: 0, fired: 0, failed: 0 };
      for (let round = 0; round < SYNC_ROUNDS; round++) {
        const items = await client.inbox({
          limit: SYNC_PAGE,
          ...(round === 0 && input.waitSeconds ? { waitSeconds: input.waitSeconds } : {}),
        });
        if (items.length === 0) break;
        totals.pulled += items.length;
        const done: string[] = [];
        try {
          for (const item of items) {
            try {
              const raw = await client.raw(item.id);
              // Gone at the relay (taken by another replica of this server, or past its time): nothing to keep.
              if (raw) {
                const receipt = await storeAgentMailMessage(
                  { db, blobs, now: () => new Date(clock()) },
                  { to: item.address, delivery: item.deliveryId, body: raw },
                );
                if (receipt.outcome === "stored") {
                  totals.stored++;
                  totals.fired += receipt.fired;
                }
                // `unknown`: the mailbox went while the message waited; the next reconcile lets the address go.
              }
              done.push(item.id);
              attempts.delete(item.id);
            } catch (error) {
              if (error instanceof AgentMailRelayUnreachableError) throw error;
              totals.failed++;
              const tries = (attempts.get(item.id) ?? 0) + 1;
              attempts.set(item.id, tries);
              if (tries >= GIVE_UP_AFTER) {
                attempts.delete(item.id);
                done.push(item.id);
              }
            }
          }
        } finally {
          if (done.length > 0) await client.ack(done).catch(() => 0);
        }
        // A page that only failed would come back the same: the next tick tries it again.
        if (items.length < SYNC_PAGE || done.length === 0) break;
      }
      return totals;
    },
    async reconcile() {
      if (!(await ready()) || !info) return { released: [], claimed: [], conflicts: [] };
      const suffix = `@${info.domain}`;
      const rows = await db
        .select({ orgId: mailAccounts.orgId, address: mailAccounts.address })
        .from(mailAccounts)
        .where(and(eq(mailAccounts.via, AGENT_MAIL_VIA), isNull(mailAccounts.revokedAt)));
      return client.reconcile(rows.filter((r) => r.address.endsWith(suffix)));
    },
  };
}
