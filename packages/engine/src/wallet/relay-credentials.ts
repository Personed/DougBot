import {
  type KeyWrapper,
  type WalletRelayCredentials,
  type WalletRelayIdentity,
  WalletRelayIdentityError,
  walletRelayUrlForm,
} from "@talos/adapters";
import { type Database, eq, schema } from "@talos/db";
import { openSecret, type SealedSecret, SealedValueError, sealSecret } from "../crypto";

const { instanceWalletRelay } = schema;

const SECRET_AAD = "instance_wallet_relay:secret";

/**
 * This installation's identity at TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §5), in the
 * `instance_wallet_relay` row (id 1), the secret sealed with the installation's key, as the connector relay's is
 * (`composioRelayCredentials`). The workspaces' credits at the relay hang on this identity, so it is never read as
 * none while a row exists: a row for another relay (compared in a normal form, `walletRelayUrlForm`) or one this
 * server can't open (another key wrapper) is a `WalletRelayIdentityError`, and the client registers nothing over it. A
 * key service that doesn't answer now is an error to retry. The first identity is stored once: a second replica's
 * registration finds the first one's row and uses it.
 */
export function walletRelayCredentials(
  db: Database,
  wrappers: () => KeyWrapper[],
  url: string,
): WalletRelayCredentials & {
  /** Replaces the stored identity: only the owner's `wallet-relay-attach`, with what TALOS's operator gave. */
  attach(credentials: WalletRelayIdentity): Promise<void>;
} {
  const relay = walletRelayUrlForm(url);
  const seal = async (credentials: WalletRelayIdentity) => {
    const [sealer] = wrappers();
    if (!sealer) throw new Error("no key wrapper to seal the wallet relay's secret");
    return {
      relayUrl: relay,
      instanceId: credentials.instanceId,
      secret: JSON.stringify(await sealSecret(sealer, credentials.secret, SECRET_AAD)),
      updatedAt: new Date(),
    };
  };
  const unusable = (instanceId: string, why: string) =>
    new WalletRelayIdentityError(`the stored identity (installation ${instanceId}) ${why}`);
  const get = async (): Promise<WalletRelayIdentity | null> => {
    const [row] = await db.select().from(instanceWalletRelay).where(eq(instanceWalletRelay.id, 1)).limit(1);
    if (!row) return null;
    if (walletRelayUrlForm(row.relayUrl) !== relay) {
      throw unusable(row.instanceId, `is for another relay (${row.relayUrl}), not ${relay}`);
    }
    let sealed: SealedSecret;
    try {
      sealed = JSON.parse(row.secret) as SealedSecret;
    } catch {
      throw unusable(row.instanceId, "has a secret that isn't sealed data");
    }
    if (!wrappers().some((w) => w.id === sealed.kekId)) {
      throw unusable(row.instanceId, `is sealed with a key this server doesn't have (${sealed.kekId})`);
    }
    try {
      return { instanceId: row.instanceId, secret: await openSecret(wrappers(), sealed, SECRET_AAD) };
    } catch (error) {
      if (error instanceof SealedValueError) throw unusable(row.instanceId, "can't be opened with this server's key");
      throw error;
    }
  };
  return {
    get,
    async save(credentials) {
      await db
        .insert(instanceWalletRelay)
        .values({ id: 1, ...(await seal(credentials)) })
        .onConflictDoNothing({ target: instanceWalletRelay.id });
      const stored = await get();
      if (!stored) throw new Error("the wallet relay's identity was not stored");
      return stored;
    },
    async attach(credentials) {
      const values = await seal(credentials);
      await db
        .insert(instanceWalletRelay)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: instanceWalletRelay.id, set: values });
    },
  };
}
