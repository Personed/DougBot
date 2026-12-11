import type { KeyWrapper } from "@talos/adapters";
import { type Database, eq, schema } from "@talos/db";
import { openSecret, type SealedSecret, SealedValueError, sealSecret } from "../crypto";

const { instanceHouseKey } = schema;

const AAD = "instance_house_key:secret";

/** The house texts' key as this installation keeps it between boots. */
export interface HouseKeyStore {
  /** Null: none is kept, or what is kept can't be opened with this server's key (another `AGENTES_SECRET`). */
  get(): Promise<string | null>;
  save(key: string): Promise<void>;
  forget(): Promise<void>;
}

/**
 * The key TALOS's wallet relay hands this installation, in the `instance_house_key` row (id 1), sealed like the
 * installation's other secrets and never written readable
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md, addendum 2026-12-05). A key service that doesn't
 * answer now is an error to retry, never "none kept".
 */
export function houseKeyStore(db: Database, wrappers: () => KeyWrapper[]): HouseKeyStore {
  const get = async () => {
    const [row] = await db.select().from(instanceHouseKey).where(eq(instanceHouseKey.id, 1)).limit(1);
    if (!row) return null;
    let sealed: SealedSecret;
    try {
      sealed = JSON.parse(row.secret) as SealedSecret;
    } catch {
      return null;
    }
    if (!wrappers().some((w) => w.id === sealed.kekId)) return null;
    try {
      return await openSecret(wrappers(), sealed, AAD);
    } catch (error) {
      if (error instanceof SealedValueError) return null;
      throw error;
    }
  };
  return {
    get,
    async save(key) {
      if ((await get()) === key) return;
      const [sealer] = wrappers();
      if (!sealer) throw new Error("no key wrapper to seal the house texts' key");
      const values = { secret: JSON.stringify(await sealSecret(sealer, key, AAD)), updatedAt: new Date() };
      await db
        .insert(instanceHouseKey)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: instanceHouseKey.id, set: values });
    },
    async forget() {
      await db.delete(instanceHouseKey).where(eq(instanceHouseKey.id, 1));
    },
  };
}
