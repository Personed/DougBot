import type { ComposioRelayCredentials, KeyWrapper } from "@talos/adapters";
import { type Database, eq, schema } from "@talos/db";
import { openSecret, type SealedSecret, SealedValueError, sealSecret } from "./crypto";

const { instanceComposioRelay } = schema;

const SECRET_AAD = "instance_composio_relay:secret";
const WEBHOOK_AAD = "instance_composio_relay:webhook_secret";

/**
 * This installation's identity at TALOS's connector relay (docs/adr/doug-0072-connectors-via-talos.md), in the
 * `instance_composio_relay` row (id 1), both secrets sealed with the installation's key, as the push relay's are
 * (`relayCredentials`). Credentials from another relay (`url` changed) or that can never open read as none, so the
 * client registers again; a key service that doesn't answer now is an error to retry.
 */
export function composioRelayCredentials(
  db: Database,
  wrappers: () => KeyWrapper[],
  url: string,
): ComposioRelayCredentials {
  const open = async (raw: string, aad: string): Promise<string | null> => {
    let sealed: SealedSecret;
    try {
      sealed = JSON.parse(raw) as SealedSecret;
    } catch {
      return null;
    }
    if (!wrappers().some((w) => w.id === sealed.kekId)) return null;
    try {
      return await openSecret(wrappers(), sealed, aad);
    } catch (error) {
      if (error instanceof SealedValueError) return null;
      throw error;
    }
  };
  return {
    async get() {
      const [row] = await db.select().from(instanceComposioRelay).where(eq(instanceComposioRelay.id, 1)).limit(1);
      if (!row || row.relayUrl !== url) return null;
      const secret = await open(row.secret, SECRET_AAD);
      const webhookSecret = await open(row.webhookSecret, WEBHOOK_AAD);
      return secret && webhookSecret ? { instanceId: row.instanceId, secret, webhookSecret } : null;
    },
    async save(credentials) {
      const [sealer] = wrappers();
      if (!sealer) throw new Error("no key wrapper to seal the connector relay's secret");
      const values = {
        relayUrl: url,
        instanceId: credentials.instanceId,
        secret: JSON.stringify(await sealSecret(sealer, credentials.secret, SECRET_AAD)),
        webhookSecret: JSON.stringify(await sealSecret(sealer, credentials.webhookSecret, WEBHOOK_AAD)),
        updatedAt: new Date(),
      };
      await db
        .insert(instanceComposioRelay)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: instanceComposioRelay.id, set: values });
    },
    async clear() {
      await db.delete(instanceComposioRelay).where(eq(instanceComposioRelay.id, 1));
    },
  };
}
