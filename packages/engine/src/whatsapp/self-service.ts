import { and, asc, eq, schema } from "@talos/db";
import { requirePermission } from "../organizations";
import { rightHandId } from "../right-hand";
import {
  createWhatsAppAccount,
  reconnectWhatsAppAccount,
  updateWhatsAppAccount,
  WHATSAPP_QR_FRESH_MS,
  type WhatsAppAccountRow,
  type WhatsAppDeps,
  whatsappGateway,
} from "./accounts";

/** The self-service state the tenant onboarding API exposes (`PAIRING` covers a pending or fresh QR session). */
export type TenantWhatsAppStatus = "DISCONNECTED" | "PAIRING" | "CONNECTED";

export interface TenantWhatsAppView {
  tenantId: string;
  status: TenantWhatsAppStatus;
  /** Data-URL PNG from whatsmeow while the code is fresh; null before the first event, after it expires and once connected. */
  qr: string | null;
  account: {
    id: string;
    label: string;
    phone: string | null;
    pushName: string | null;
    agentId: string | null;
    agentOn: boolean;
  } | null;
}

const QR_WAIT_MS = 8_000;
const QR_POLL_MS = 250;

const stateOf = (row: WhatsAppAccountRow | null): TenantWhatsAppStatus => {
  if (!row) return "DISCONNECTED";
  if (row.status === "connected") return "CONNECTED";
  if (row.status === "pending" || row.status === "qr") return "PAIRING";
  return "DISCONNECTED";
};

function tenantView(orgId: string, row: WhatsAppAccountRow | null, now = Date.now()): TenantWhatsAppView {
  const fresh = row?.status === "qr" && row.qrAt && now - row.qrAt.getTime() < WHATSAPP_QR_FRESH_MS;
  return {
    tenantId: orgId,
    status: stateOf(row),
    qr: row && fresh ? row.qrImage : null,
    account: row
      ? {
          id: row.id,
          label: row.label,
          phone: row.phone,
          pushName: row.pushName,
          agentId: row.agentId,
          agentOn: row.agentId !== null && row.agentOn,
        }
      : null,
  };
}

/** The workspace's first whatsmeow number: the tenant's self-service session. Meta Cloud numbers are a separate API. */
async function primaryRow(deps: Pick<WhatsAppDeps, "db">, orgId: string) {
  const rows = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.orgId, orgId))
    .orderBy(asc(schema.whatsappAccounts.createdAt));
  return rows.find((row) => row.provider !== "meta") ?? null;
}

async function rowById(deps: Pick<WhatsAppDeps, "db">, orgId: string, id: string) {
  const [row] = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(and(eq(schema.whatsappAccounts.id, id), eq(schema.whatsappAccounts.orgId, orgId)));
  return row ?? null;
}

/** Current tenant state. Reading the QR is connecting, so it needs `manage_connectors` just like the full WhatsApp API. */
export async function getTenantWhatsAppStatus(
  deps: WhatsAppDeps,
  userId: string,
  orgId: string,
): Promise<TenantWhatsAppView> {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  return tenantView(orgId, await primaryRow(deps, orgId));
}

/**
 * Starts (or resumes) the tenant's one self-service whatsmeow session. The first session is bound to the workspace's
 * right hand, so the webhook already authenticated by instance token routes incoming messages to that tenant's main
 * agent without another setup step. A later `agentId` chosen in the full WhatsApp settings is never overwritten here.
 */
export async function pairTenantWhatsApp(
  deps: WhatsAppDeps,
  userId: string,
  orgId: string,
  options: { waitForQrMs?: number; now?: () => number } = {},
): Promise<TenantWhatsAppView> {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  whatsappGateway(deps);
  let row = await primaryRow(deps, orgId);
  if (!row) {
    const made = await createWhatsAppAccount(deps, userId, orgId, { label: "WhatsApp" });
    const mainAgent = await rightHandId(deps.db, orgId);
    if (mainAgent) {
      await updateWhatsAppAccount(deps, userId, orgId, made.id, { agentId: mainAgent, agentOn: true });
    }
    row = await rowById(deps, orgId, made.id);
  } else if (row.status === "disconnected" || row.status === "logged_out") {
    const again = await reconnectWhatsAppAccount(deps, userId, orgId, row.id);
    row = await rowById(deps, orgId, again.id);
  }
  if (!row) return tenantView(orgId, null);

  // whatsmeow emits the first QR asynchronously after connect. Self-service onboarding expects the pairing answer
  // itself to carry it whenever possible, so wait briefly here; clients still poll `/status` for refreshes/expiry.
  const waitMs = options.waitForQrMs ?? QR_WAIT_MS;
  const now = options.now ?? Date.now;
  const deadline = now() + waitMs;
  while (stateOf(row) === "PAIRING" && !(row.status === "qr" && row.qrImage) && now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, QR_POLL_MS));
    row = (await rowById(deps, orgId, row.id)) ?? row;
  }
  return tenantView(orgId, row, now());
}
