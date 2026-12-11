import type { ApprovalPortal, PortalCard, PortalType } from "@talos/adapters";
import { and, desc, type Executor, eq, inArray, schema } from "@talos/db";
import { archivePortalCard } from "./portal-attachments";

const { portalCardFileBackups } = schema;

export type CardBackupReason = "card_deleted" | "file_removed" | "file_replaced" | "card_sent" | "item_deleted";

export interface CardFileRef {
  id: string;
  name: string;
  blobKey?: string | null;
}

export interface BackupCardLike {
  id: string;
  client: string;
  title?: string;
  type?: PortalType | string;
  state?: "todo" | "doing" | string;
  caption?: string;
  date?: string | null;
  editor?: string | null;
  owner?: string | null;
  note?: string;
  files?: { id: string; name: string }[];
  produceOn?: string | null;
  list?: string | null;
  order?: number;
  description?: string;
  labels?: string[];
  members?: string[];
  item?: string | null;
  task?: string | null;
  done?: boolean;
}

export interface PortalCardFileBackupRecord {
  id: string;
  orgId: string;
  client: string;
  cardId: string;
  cardTitle: string;
  cardType: string;
  cardSnapshot: Record<string, unknown>;
  artifactId: string;
  fileName: string;
  blobKey: string | null;
  reason: string;
  by: string | null;
  createdAt: Date;
  restoredAt: Date | null;
}

function snapshotOf(card: BackupCardLike): Record<string, unknown> {
  return {
    id: card.id,
    client: card.client,
    title: card.title ?? "",
    type: card.type ?? "image",
    state: card.state ?? "todo",
    caption: card.caption ?? "",
    date: card.date ?? null,
    editor: card.editor ?? null,
    owner: card.owner ?? null,
    note: card.note ?? "",
    files: card.files ?? [],
    produceOn: card.produceOn ?? null,
    list: card.list ?? null,
    order: card.order ?? 0,
    description: card.description ?? "",
    labels: card.labels ?? [],
    members: card.members ?? [],
    item: card.item ?? null,
    task: card.task ?? null,
    done: card.done ?? false,
  };
}

/**
 * Records a recoverable backup of every file of a card before it is removed, replaced, sent or deleted.
 * Never deletes any Drive artifact or stored blob; every row keeps the file reference, optional blob key and full card snapshot.
 */
export async function backupCardFiles(
  db: Executor,
  orgId: string,
  input: {
    card: BackupCardLike;
    files?: CardFileRef[];
    reason: CardBackupReason;
    by?: string | null;
  },
): Promise<PortalCardFileBackupRecord[]> {
  const sourceFiles: CardFileRef[] = input.files ?? input.card.files ?? [];
  const seen = new Set<string>();
  const unique: CardFileRef[] = [];
  for (const file of sourceFiles) {
    const key = `${file.id}::${file.blobKey ?? ""}`;
    if (!file.id || seen.has(key)) continue;
    seen.add(key);
    unique.push(file);
  }
  if (unique.length === 0) return [];
  const snapshot = snapshotOf(input.card);
  const rows = await db
    .insert(portalCardFileBackups)
    .values(
      unique.map((file) => ({
        orgId,
        client: input.card.client,
        cardId: input.card.id,
        cardTitle: input.card.title ?? "",
        cardType: String(input.card.type ?? "image"),
        cardSnapshot: snapshot,
        artifactId: file.id,
        fileName: file.name ?? "",
        blobKey: file.blobKey ?? null,
        reason: input.reason,
        by: input.by ?? null,
      })),
    )
    .returning();
  return rows;
}

/** Lists recoverable backups for a workspace, optionally filtered by card or client (newest first). */
export async function listCardFileBackups(
  db: Executor,
  orgId: string,
  filter?: { cardId?: string; client?: string },
): Promise<PortalCardFileBackupRecord[]> {
  const conditions = [eq(portalCardFileBackups.orgId, orgId)];
  if (filter?.cardId) conditions.push(eq(portalCardFileBackups.cardId, filter.cardId));
  if (filter?.client) conditions.push(eq(portalCardFileBackups.client, filter.client));
  return db
    .select()
    .from(portalCardFileBackups)
    .where(and(...conditions))
    .orderBy(desc(portalCardFileBackups.createdAt));
}

const VALID_TYPES = new Set<PortalType>(["reel", "carousel", "image", "story"]);

/**
 * Restores backed-up files for `cardId`: merges missing files back onto the card if it still exists, or recreates
 * the card from its latest snapshot with all backed-up files if it was deleted. Marks the restored rows.
 */
export async function restoreCardFiles(
  db: Executor,
  portal: ApprovalPortal,
  orgId: string,
  cardId: string,
  by?: string,
): Promise<{ card: PortalCard; restoredCount: number } | null> {
  const backups = await listCardFileBackups(db, orgId, { cardId });
  if (backups.length === 0) return null;
  const latest = backups[0] as PortalCardFileBackupRecord;
  const uniqueFiles = new Map<string, { id: string; name: string }>();
  for (const row of backups) {
    if (!uniqueFiles.has(row.artifactId)) {
      uniqueFiles.set(row.artifactId, { id: row.artifactId, name: row.fileName });
    }
  }
  const recovered = [...uniqueFiles.values()];
  const existing = (await portal.cards(latest.client).catch(() => [])).find((c) => c.id === cardId);
  let card: PortalCard;
  let restoredCount = 0;
  if (existing) {
    const have = new Set(existing.files.map((f) => f.id));
    const missing = recovered.filter((f) => !have.has(f.id));
    restoredCount = missing.length;
    card =
      missing.length > 0
        ? await portal.updateCard(existing.id, { files: [...existing.files, ...missing] }, by)
        : existing;
  } else {
    const snap = latest.cardSnapshot;
    const rawType = typeof snap.type === "string" ? snap.type : latest.cardType;
    const type: PortalType = VALID_TYPES.has(rawType as PortalType) ? (rawType as PortalType) : "image";
    card = await portal.createCard(
      latest.client,
      {
        title: (typeof snap.title === "string" && snap.title.trim()) || latest.cardTitle || "Restored card",
        type,
        state: snap.state === "doing" ? "doing" : "todo",
        caption: typeof snap.caption === "string" ? snap.caption : "",
        date: typeof snap.date === "string" ? snap.date : null,
        produceOn: typeof snap.produceOn === "string" ? snap.produceOn : null,
        editor: typeof snap.editor === "string" ? snap.editor : null,
        owner: typeof snap.owner === "string" ? snap.owner : null,
        note: typeof snap.note === "string" ? snap.note : "",
        description: typeof snap.description === "string" ? snap.description : "",
        labels: Array.isArray(snap.labels) ? snap.labels.map(String) : [],
        members: Array.isArray(snap.members) ? snap.members.map(String) : [],
        files: recovered,
      },
      by,
    );
    restoredCount = recovered.length;
  }
  await db
    .update(portalCardFileBackups)
    .set({ restoredAt: new Date() })
    .where(
      and(
        eq(portalCardFileBackups.orgId, orgId),
        inArray(
          portalCardFileBackups.id,
          backups.map((b) => b.id),
        ),
      ),
    );
  return { card, restoredCount };
}

/**
 * Deletes a card after backing up every file attached to it. Works for both the embedded portal and external bridges:
 * card files are always preserved in recoverable backup before deletion. A non-finance card's snapshot is also kept
 * (`archivePortalCard`), so agents can still open the card and read its files once it is gone; that is best effort and
 * never keeps the card from being deleted.
 */
export async function safeDeleteCard(
  db: Executor | null | undefined,
  portal: ApprovalPortal,
  orgId: string,
  cardId: string,
  by?: string,
): Promise<void> {
  if (db) {
    const existing = (await portal.cards().catch(() => [])).find((c) => c.id === cardId);
    if (existing && existing.files.length > 0) {
      await backupCardFiles(db, orgId, { card: existing, files: existing.files, reason: "card_deleted", by });
    }
    if (existing && !existing.finance) await archivePortalCard(db, orgId, existing, by ?? null).catch(() => {});
  }
  await portal.deleteCard(cardId, by);
}
