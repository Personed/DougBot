import { and, type Database, eq, isNull, schema } from "@talos/db";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { GOOGLE_GMAIL_MODIFY_SCOPE } from "../connectors/native/google/oauth";
import { normalizeAddress } from "./text";

const { mailAccounts, mailWatches } = schema;

/**
 * Keeps the unified Gmail `mail_accounts` row in step when a native `google-workspace` connection finishes OAuth.
 * Coexists safely with active Composio Gmail accounts on the same address unless explicitly migrated.
 */
export async function syncGoogleWorkspaceMailbox(
  deps: { db: Database; now?: () => Date },
  connection: {
    id: string;
    orgId: string;
    connector: string;
    oauthScopes: string | null;
    accountLabel: string | null;
    ownerUserId: string | null;
    label: string;
  },
  actorId: string,
): Promise<string | null> {
  if (connection.connector !== "google-workspace" || !connection.accountLabel) return null;
  const granted = new Set((connection.oauthScopes ?? "").split(/[\s,]+/).filter(Boolean));
  if (connection.oauthScopes !== null && !granted.has(GOOGLE_GMAIL_MODIFY_SCOPE)) return null;

  const address = normalizeAddress(connection.accountLabel);
  if (!address) return null;
  const now = deps.now?.() ?? new Date();

  const reactivateWatches = async (accountId: string) => {
    await deps.db
      .update(mailWatches)
      .set({ status: "active", lastError: null, updatedAt: now })
      .where(and(eq(mailWatches.accountId, accountId), eq(mailWatches.status, "needs_reconnect")));
  };

  const [byConn] = await deps.db
    .select()
    .from(mailAccounts)
    .where(
      and(
        eq(mailAccounts.orgId, connection.orgId),
        eq(mailAccounts.connectorConnectionId, connection.id),
        isNull(mailAccounts.revokedAt),
      ),
    );
  if (byConn) {
    await deps.db
      .update(mailAccounts)
      .set({ address, status: "active", lastError: null, updatedAt: now })
      .where(eq(mailAccounts.id, byConn.id));
    await reactivateWatches(byConn.id);
    return byConn.id;
  }

  const [byAddr] = await deps.db
    .select()
    .from(mailAccounts)
    .where(
      and(eq(mailAccounts.orgId, connection.orgId), eq(mailAccounts.address, address), isNull(mailAccounts.revokedAt)),
    );
  if (byAddr) {
    if (byAddr.via === "google" || (byAddr.via === "composio" && byAddr.status === "needs_reconnect")) {
      await deps.db
        .update(mailAccounts)
        .set({
          via: "google",
          provider: "gmail",
          connectorConnectionId: connection.id,
          externalAccountId: null,
          status: "active",
          lastError: null,
          updatedAt: now,
        })
        .where(eq(mailAccounts.id, byAddr.id));
      await deps.db
        .update(mailWatches)
        .set({ externalTriggerId: null, status: "active", lastError: null, updatedAt: now })
        .where(eq(mailWatches.accountId, byAddr.id));
      return byAddr.id;
    }
    // Active Composio (or IMAP) mailbox with this address stays untouched until the user chooses to migrate.
    return null;
  }

  const id = crypto.randomUUID();
  await deps.db.insert(mailAccounts).values({
    id,
    orgId: connection.orgId,
    provider: "gmail",
    via: "google",
    address,
    label: connection.label || address,
    status: "active",
    connectorConnectionId: connection.id,
    createdByUserId: connection.ownerUserId ?? actorId,
  });
  await recordAudit(deps.db, {
    orgId: connection.orgId,
    ...actingFor(actorId),
    action: "mail_account.connected",
    target: { type: "mail_account", id },
    details: { via: "google", provider: "gmail", address },
  });
  return id;
}
