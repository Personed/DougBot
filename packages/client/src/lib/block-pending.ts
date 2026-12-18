/**
 * A live block's edits not yet confirmed by the server. They stay in the query cache, which the apps' snapshots
 * persist, so a reload can show and send them again. Each write keeps its `clientRequestId`: a retry after a lost
 * answer is the same write, never a duplicate.
 */
export interface PendingBlockWrite {
  id: string;
  values: Record<string, unknown>;
  /** Already offered to the server once: later edits start another write instead of changing this one's digest. */
  sending?: true;
}

export interface PendingBlockWrites {
  owner: string;
  writes: PendingBlockWrite[];
}

export const emptyPendingBlockWrites = (owner = ""): PendingBlockWrites => ({ owner, writes: [] });

const valuesOf = (raw: unknown): Record<string, unknown> | null =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : null;

/** Only the shape this version can send; anything else in an old or corrupted snapshot is dropped. */
export function readPendingBlockWrites(raw: unknown): PendingBlockWrites {
  if (!raw || typeof raw !== "object") return emptyPendingBlockWrites();
  const data = raw as Partial<PendingBlockWrites>;
  const writes = (Array.isArray(data.writes) ? data.writes : []).flatMap((write) => {
    if (!write || typeof write !== "object" || typeof write.id !== "string" || write.id.length === 0) return [];
    const values = valuesOf(write.values);
    return values && Object.keys(values).length > 0
      ? [{ id: write.id, values, ...(write.sending === true ? { sending: true as const } : {}) }]
      : [];
  });
  return { owner: typeof data.owner === "string" ? data.owner : "", writes };
}

/** The person's current values, in write order: later edits win. */
export function pendingBlockValues(pending: PendingBlockWrites): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const write of pending.writes) Object.assign(out, write.values);
  return out;
}

/**
 * Merges a new edit into the last write until that write goes to the server. Once it is `sending`, its answer may
 * already be on the way back or its digest stored, so a later edit becomes the next write.
 */
export function addPendingBlockWrite(
  pending: PendingBlockWrites,
  owner: string,
  values: Record<string, unknown>,
  id: string,
): PendingBlockWrites {
  if (pending.owner !== owner) return pending;
  const writes = [...pending.writes];
  const last = writes.at(-1);
  if (last && !last.sending) writes[writes.length - 1] = { ...last, values: { ...last.values, ...values } };
  else writes.push({ id, values });
  return { owner, writes };
}

export function markPendingBlockWriteSending(pending: PendingBlockWrites, id: string): PendingBlockWrites {
  return {
    ...pending,
    writes: pending.writes.map((write) => (write.id === id ? { ...write, sending: true as const } : write)),
  };
}

export function removePendingBlockWrite(pending: PendingBlockWrites, id: string): PendingBlockWrites {
  return { ...pending, writes: pending.writes.filter((write) => write.id !== id) };
}
