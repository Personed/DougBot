import { randomUUID } from "node:crypto";
import type { Config } from "@talos/config";
import type { Database } from "@talos/db";
import { countUsers } from "@talos/engine/organizations";
import { hashPassword } from "better-auth/crypto";
import type { Logger } from "./logger";
import { createOwnerAccount, fallbackOwnerClaimToken, OwnerExists } from "./owner-claim";

/**
 * The installation administrator declared in the environment. Written only while the database has no users;
 * after that the variables are inert, so a later deploy can't replace the owner by changing them.
 */
export async function seedInitialAdmin(db: Database, config: Config, log: Logger): Promise<boolean> {
  if (!config.TALOS_ADMIN_EMAIL || !config.TALOS_ADMIN_PASSWORD) return false;
  if ((await countUsers(db)) > 0) return false;
  const email = config.TALOS_ADMIN_EMAIL.toLowerCase();
  try {
    await createOwnerAccount(db, log, {
      id: randomUUID(),
      name: "Administrator",
      email,
      passwordHash: await hashPassword(config.TALOS_ADMIN_PASSWORD),
    });
  } catch (error) {
    if (error instanceof OwnerExists) return false;
    throw error;
  }
  log.warn("initial administrator account seeded from environment");
  return true;
}

/**
 * Self-hosted instances without installer-provided owner credentials still need a way in. The boot log is
 * readable only by whoever operates the host, so it carries a one-shot owner link derived from the master secret.
 */
export function firstOwnerSetupUrl(config: Config): string {
  const ownerSetupUrl = new URL("/owner", config.PUBLIC_URL);
  ownerSetupUrl.hash = `claim=${fallbackOwnerClaimToken(config)}`;
  return ownerSetupUrl.toString();
}

export function logFirstOwnerSetup(config: Config, log: Logger, users: number) {
  if (users > 0 || config.ALLOW_SIGNUP || config.OWNER_CLAIM_SHA256 || config.OWNER_KEY_SHA256) return;
  log.warn("first account setup is protected; open the owner link printed here to claim this installation", {
    ownerSetupUrl: firstOwnerSetupUrl(config),
  });
}
