import { createHash } from "node:crypto";
import { redactCommon } from "@talos/adapters";
import { and, type Database, eq, inArray, isNull, lt, schema } from "@talos/db";
import { addShape } from "@talos/live/canvas";
import {
  ACTED_STATE,
  type BlockSpec,
  BlockSpecError,
  type ContentKind,
  compileBlock,
  currentDiagram,
  DIAGRAM_STATE_PREFIX,
  diagramCanvasKey,
  diagramEdgesKey,
  diagramNodeEdit,
  diagramNodeKey,
  findDiagram,
  type PersistedPipelineExecution,
  type PersistedPipelineState,
  PIPELINE_STATE,
  type PipelineAction,
  type PipelineStage,
  parseBlockSpec,
  readPipelineState,
  type Value,
  viewBlock,
} from "@talos/ui/blocks/spec";
import { type ArtifactDeps, excerptOf, getArtifact, prepareLiveArtifact } from "./artifacts";
import { requireChannelAccess } from "./channels";
import { simulateDiagramFlow } from "./diagram-flow";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishListChanged } from "./events";
import { liveProblems, newLiveDoc, overLimit } from "./live/preview";
import { can } from "./organizations";
import { enqueueIndex } from "./search";
import { neutralizeUntrusted, untrustedBlock } from "./untrusted";

const { artifacts, blockStateRequests, blockStates, users } = schema;

/**
 * One state per live block for everyone (ADR 0113): what a person sets in a block is kept here and reaches everyone
 * looking at it at once (`block.state`), so nobody sees a different result, and the agent reads the same. A random
 * pick is the server's (`drawBlock`): a page drawing on its own would give each person another answer.
 */

/** A whole state, as JSON. */
export const BLOCK_STATE_BYTES = 16_000;
/** Values set in one call. */
export const BLOCK_STATE_KEYS = 64;
/** Options a draw picks from. */
export const DRAW_OPTIONS = 100;
const KEY = /^[A-Za-z_][\w-]{0,63}$/;

/** Every text in a value, however deep. */
function textsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) textsOf(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) textsOf(v, out);
  return out;
}

/** Names a page gives a value that asks for a secret, in the languages people answer in. */
const SECRET_NAME =
  /password|passwd|senha|contrase|secret|api[_-]?key|(access|auth)[_-]?token|cvv|cvc|card[_-]?number|cart[aã]o|tarjeta/i;

/**
 * A key or a password typed into a block would be kept and shown to everyone in the conversation, and to the agent:
 * refused, whether it looks like one or the page named it as one (a page can be made to ask for it). Secrets go
 * through `request_secret`, which keeps them off the conversation.
 */
const holdsSecret = (values: Record<string, unknown>) =>
  Object.entries(values).some(
    ([name, value]) =>
      (SECRET_NAME.test(name) && textsOf(value).some((t) => t.trim() !== "")) ||
      textsOf(value).some((text) => redactCommon(text) !== text),
  );
const OPTION_CHARS = 200;

export interface BlockChange {
  /** The person who set it last. */
  by: string;
  name: string;
  at: string;
  /** Drawn by the server among this many options. */
  drawn?: number;
}

/** A block's shared state, as the apps and the agent read it. */
export interface BlockStateView {
  id: string;
  version: number;
  state: Record<string, unknown>;
  changes: Record<string, BlockChange>;
  /** Goes up on every change: the newest one wins in an app. */
  rev: number;
}

type Row = typeof blockStates.$inferSelect;

async function namesOf(db: Database, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

type StateResult = Pick<Row, "state" | "changes" | "rev">;

async function viewOf(
  db: Database,
  id: string,
  version: number,
  row: StateResult | undefined,
): Promise<BlockStateView> {
  if (!row) return { id, version, state: {}, changes: {}, rev: 0 };
  const names = await namesOf(db, [...new Set(Object.values(row.changes).map((c) => c.by))]);
  const changes: Record<string, BlockChange> = {};
  for (const [key, c] of Object.entries(row.changes)) changes[key] = { ...c, name: names.get(c.by) ?? "" };
  return { id, version, state: row.state, changes, rev: row.rev };
}

interface WriteOptions {
  expectedRev?: number;
  clientRequestId?: string;
}

function stateRequestDigest(artifactId: string, version: number, expectedRev: number | undefined, values: object) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return createHash("sha256")
    .update(JSON.stringify([artifactId, version, expectedRev, canonical(values)]))
    .digest("hex");
}

export async function pruneBlockStateRequests(db: Database, now = Date.now()) {
  await db.delete(blockStateRequests).where(lt(blockStateRequests.createdAt, new Date(now - 7 * 24 * 3600_000)));
}

/**
 * A connected app's view takes nothing back from its page (docs/adr/doug-0133-mcp-apps-inline-cards.md): an app that
 * doesn't know the kind (an older phone build) runs it as an agent's own page, and its writes stop here.
 */
export function refuseAppView(content: { kind: string; app?: unknown }) {
  if (content.kind === "block" && content.app !== undefined) {
    throw new ForbiddenError("A connected app's view can't write to the conversation");
  }
}

/** The block at `version`, for a person who can see its conversation. */
async function blockFor(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string, version: number) {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId, version);
  if (a.kind !== "block" || !a.channelId) throw new NotFoundError("Block not found");
  return { ...a, channelId: a.channelId };
}

/** A block's state now, for someone who can see its conversation. */
export async function getBlockState(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
): Promise<BlockStateView> {
  await blockFor(deps, userId, orgId, artifactId, version);
  const [row] = await deps.db
    .select()
    .from(blockStates)
    .where(and(eq(blockStates.artifactId, artifactId), eq(blockStates.version, version), eq(blockStates.orgId, orgId)));
  return viewOf(deps.db, artifactId, version, row);
}

/** Merges `values` into the block's state as `userId`'s change, and tells everyone looking. */
async function write(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  values: Record<string, unknown>,
  drawn?: number,
  /** The server's own mark that a button's action ran (`ACTED_STATE`), merged into what is there. */
  acted?: string,
  options?: WriteOptions,
): Promise<BlockStateView> {
  const a = await blockFor(deps, userId, orgId, artifactId, version);
  refuseAppView(a.content);
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, a.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const keys = Object.keys(values);
  if (keys.length === 0) throw new ValidationError("Nothing to set");
  if (keys.length > BLOCK_STATE_KEYS) throw new ValidationError("Too many values at once");
  if (keys.some((k) => !KEY.test(k))) throw new ValidationError("A value has an invalid name");
  // Only the server says a button's action ran (docs/adr/doug-0020-doug-sector-cards.md §4).
  if (!acted && keys.includes(ACTED_STATE)) throw new ValidationError("A value has an invalid name");
  // A block's way to Gestão is the server's too (docs/adr/doug-0152-jev-content-pipeline.md): only `writeBlockPipeline`.
  if (keys.includes(PIPELINE_STATE) || keys.some((key) => key.startsWith(DIAGRAM_STATE_PREFIX)))
    throw new ValidationError("A value has an invalid name");
  if (holdsSecret(values)) {
    throw new ValidationError("That looks like a password or a key: everyone here would see it", "block.secret");
  }
  const at = new Date().toISOString();
  const { expectedRev, clientRequestId } = options ?? {};
  if (JSON.stringify(values).length > BLOCK_STATE_BYTES) throw new ValidationError("This block holds too much");
  const digest = clientRequestId ? stateRequestDigest(artifactId, version, expectedRev, values) : null;
  const requestKey = clientRequestId
    ? and(
        eq(blockStateRequests.orgId, orgId),
        eq(blockStateRequests.userId, userId),
        eq(blockStateRequests.clientRequestId, clientRequestId),
      )
    : undefined;
  const { row, changed } = await deps.db.transaction(async (tx) => {
    if (clientRequestId && digest) {
      const [claimed] = await tx
        .insert(blockStateRequests)
        .values({ orgId, userId, clientRequestId, artifactId, digest })
        .onConflictDoNothing()
        .returning({ digest: blockStateRequests.digest });
      if (!claimed) {
        const [earlier] = await tx.select().from(blockStateRequests).where(requestKey);
        if (earlier?.digest !== digest || !earlier.result) {
          throw new ConflictError("This request ID was already used", "block.request_conflict");
        }
        return { row: earlier.result, changed: false };
      }
    }
    if (clientRequestId || expectedRev !== undefined) {
      const [current] = await tx
        .select({ version: artifacts.currentVersion })
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)))
        .for("update");
      if (current?.version !== version) {
        throw new ConflictError("This block has a newer version. Reload and try again.", "block.version_conflict");
      }
    }
    await tx
      .insert(blockStates)
      .values({ artifactId, version, orgId })
      .onConflictDoNothing({ target: [blockStates.artifactId, blockStates.version] });
    const [old] = await tx
      .select()
      .from(blockStates)
      .where(and(eq(blockStates.artifactId, artifactId), eq(blockStates.version, version)))
      .for("update");
    if (!old) throw new NotFoundError("Block not found");
    if (expectedRev !== undefined && old.rev !== expectedRev) {
      throw new ConflictError("This block changed. Reload and try again.", "block.revision_conflict", { rev: old.rev });
    }
    const was = old.state[ACTED_STATE];
    const marks = typeof was === "object" && was !== null && !Array.isArray(was) ? was : {};
    const state = acted ? { ...old.state, [ACTED_STATE]: { ...marks, [acted]: "done" } } : { ...old.state, ...values };
    if (JSON.stringify(state).length > BLOCK_STATE_BYTES) throw new ValidationError("This block holds too much");
    const changes = { ...old.changes };
    for (const key of keys) changes[key] = { by: userId, at, ...(drawn ? { drawn } : {}) };
    const [next] = await tx
      .update(blockStates)
      .set({ state, changes, rev: old.rev + 1, updatedAt: new Date(at) })
      .where(and(eq(blockStates.artifactId, artifactId), eq(blockStates.version, version)))
      .returning();
    if (!next) throw new NotFoundError("Block not found");
    const row = { state: next.state, changes: next.changes, rev: next.rev };
    if (requestKey) await tx.update(blockStateRequests).set({ result: row }).where(requestKey);
    return { row, changed: true };
  });
  const block = await viewOf(deps.db, artifactId, version, row);
  if (changed) await publishChannelEvent(deps.pubsub, { type: "block.state", channelId: a.channelId, block });
  return block;
}

/** What a person set in a block: the values it changed, the same for everyone. */
export function setBlockState(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: { version: number; values: Record<string, unknown> } & WriteOptions,
): Promise<BlockStateView> {
  return write(deps, userId, orgId, artifactId, input.version, input.values, undefined, undefined, input);
}

export type DiagramChange =
  | { type: "node"; id: string; expected: number; x?: number; y?: number; label?: string; remove?: true }
  | { type: "edge"; id: string; expected: number; from?: string; to?: string; label?: string; remove?: true };

export interface DiagramSimulationInput {
  version: number;
  rev: number;
  name: string;
  nodes: { id: string; op: string; minimum?: number }[];
  branches: Record<string, boolean>;
  sample: unknown;
}

export async function diagramSimulationGraph(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: DiagramSimulationInput,
) {
  const block = await blockFor(deps, userId, orgId, artifactId, input.version);
  refuseAppView(block.content);
  const diagram = block.content.kind === "block" && block.content.spec && findDiagram(block.content.spec, input.name);
  if (!diagram) throw new NotFoundError("Diagram not found");
  const [currentRevision] = await deps.db
    .select({ version: artifacts.currentVersion, rev: blockStates.rev, state: blockStates.state })
    .from(artifacts)
    .leftJoin(
      blockStates,
      and(
        eq(blockStates.orgId, artifacts.orgId),
        eq(blockStates.artifactId, artifacts.id),
        eq(blockStates.version, artifacts.currentVersion),
      ),
    )
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)));
  if (currentRevision?.version !== input.version || (currentRevision.rev ?? 0) !== input.rev) {
    throw new ConflictError("This diagram has changed", "block.revision_conflict");
  }
  const state = currentRevision.state ?? {};
  if (state[diagramCanvasKey(input.name)]) {
    throw new ConflictError("This diagram now lives in the canvas");
  }
  const current = currentDiagram(diagram, state);
  const known = new Map(current.nodes.map((node) => [node.id, node]));
  if (
    input.nodes.length !== known.size ||
    input.nodes.some(({ id }) => !known.has(id)) ||
    Object.keys(input.branches).some((id) => !current.edges.some((edge) => edge.id === id))
  ) {
    throw new ValidationError("Operations and branches must refer to the current diagram", "diagram.flow_invalid");
  }
  return {
    block,
    graph: {
      nodes: input.nodes,
      edges: current.edges.map(({ id, from, to }) => ({
        from,
        to,
        branch: Object.hasOwn(input.branches, id) ? input.branches[id] : undefined,
      })),
    },
  };
}

export async function simulateBlockDiagram(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: DiagramSimulationInput,
) {
  const { graph } = await diagramSimulationGraph(deps, userId, orgId, artifactId, input);
  const result = simulateDiagramFlow(graph, input.sample);
  return { ...result, version: input.version, rev: input.rev };
}

async function changeDiagram(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  name: string,
  change?: DiagramChange,
) {
  const actor = { type: "person" as const, userId };
  const a = await blockFor(deps, userId, orgId, artifactId, version);
  refuseAppView(a.content);
  if (a.version !== version) throw new ConflictError("This block has a newer version", "block.version_conflict");
  const spec = a.content.kind === "block" ? a.content.spec : undefined;
  const original = spec && findDiagram(spec, name);
  if (!original) throw new NotFoundError("Diagram not found");
  const canvasKey = diagramCanvasKey(name);
  const filter = and(
    eq(blockStates.artifactId, artifactId),
    eq(blockStates.version, version),
    eq(blockStates.orgId, orgId),
  );
  let staged: Awaited<ReturnType<typeof prepareLiveArtifact>> | undefined;
  let preparedRev = 0;
  if (!change) {
    const { membership } = await requireChannelAccess(deps.db, userId, orgId, a.channelId);
    if (!can(membership, "post")) throw new ForbiddenError();
    const [snapshot] = await deps.db.select().from(blockStates).where(filter);
    preparedRev = snapshot?.rev ?? 0;
    if (typeof snapshot?.state[canvasKey] !== "string") {
      const diagram = currentDiagram(original, snapshot?.state ?? {});
      const doc = newLiveDoc("canvas");
      try {
        drawCanvasDiagram(doc, diagram);
        if (overLimit(doc, "canvas") || liveProblems(doc).length) throw new ValidationError("Invalid canvas");
        staged = await prepareLiveArtifact(deps, actor, orgId, {
          kind: "canvas",
          title: diagram.label,
          channelId: a.channelId,
          threadId: a.threadId,
          note: `Diagram ${artifactId}@${version}/${name}`,
          doc,
        });
      } finally {
        doc.destroy();
      }
    }
  }
  const outcome = await deps.db
    .transaction(async (tx) => {
      const db: Database = tx;
      const scoped = { ...deps, db, pubsub: undefined };
      const { membership } = await requireChannelAccess(db, userId, orgId, a.channelId);
      if (!can(membership, "post")) throw new ForbiddenError();
      const [head] = await tx
        .select({
          version: artifacts.currentVersion,
          excerpt: artifacts.excerpt,
          inDrive: artifacts.inDrive,
          channelId: artifacts.channelId,
          threadId: artifacts.threadId,
        })
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)))
        .for("update");
      if (head?.version !== version)
        throw new ConflictError("This block has a newer version", "block.version_conflict");
      if (head.channelId !== a.channelId || head.threadId !== a.threadId)
        throw new ConflictError("The block was moved");
      await tx.insert(blockStates).values({ artifactId, version, orgId }).onConflictDoNothing();
      const [old] = await tx.select().from(blockStates).where(filter).for("update");
      if (!old) throw new NotFoundError("Block not found");
      const canvas = old.state[canvasKey];
      if (typeof canvas === "string") {
        if (change) throw new ConflictError("This diagram now lives in the canvas");
        return { channelId: a.channelId, row: old, canvasId: canvas, changed: false };
      }
      const diagram = currentDiagram(original, old.state);
      let canvasId: string | undefined;
      let created: Awaited<ReturnType<NonNullable<typeof staged>["insert"]>>["artifact"] | undefined;
      let key: string;
      let value: unknown;
      if (!change) {
        if (!staged || preparedRev !== old.rev)
          throw new ConflictError("This diagram has changed", "block.revision_conflict");
        if (!can(membership, "upload_files")) throw new ForbiddenError();
        created = (await staged.insert(scoped)).artifact;
        canvasId = created.id;
        key = canvasKey;
        value = canvasId;
      } else if (change.type === "node") {
        key = diagramNodeKey(name, change.id);
        const node = diagram.nodes.find(({ id }) => id === change.id);
        if (!node || node.rev !== change.expected)
          throw new ConflictError("This node has changed", "block.revision_conflict");
        value = diagramNodeEdit({
          x: change.x ?? node.x,
          y: change.y ?? node.y,
          label: change.label ?? node.label,
          removed: change.remove === true,
          rev: old.rev + 1,
        });
        if (!value) throw new ValidationError("Invalid diagram node");
      } else {
        if (old.rev !== change.expected) throw new ConflictError("This diagram has changed", "block.revision_conflict");
        key = diagramEdgesKey(name);
        const previous = diagram.edges.find(({ id }) => id === change.id);
        if (change.remove && !previous) throw new NotFoundError("Connection not found");
        const next = {
          id: change.id,
          from: change.from ?? previous?.from,
          to: change.to ?? previous?.to,
          label: change.label ?? previous?.label,
        };
        const edges = change.remove
          ? diagram.edges.filter(({ id }) => id !== change.id)
          : previous
            ? diagram.edges.map((edge) => (edge.id === change.id ? next : edge))
            : [...diagram.edges, next];
        value = edges;
      }
      if (change && holdsSecret({ value }))
        throw new ValidationError("That looks like a password or a key", "block.secret");
      const at = new Date();
      const state = { ...old.state, [key]: value };
      if (JSON.stringify(state).length > BLOCK_STATE_BYTES) throw new ValidationError("This block holds too much");
      if (change) {
        const edited = currentDiagram(original, state);
        if (edited.nodes.length === 0) throw new ValidationError("The diagram must keep at least one node");
        try {
          const spec = parseBlockSpec({
            parts: [{ ...edited, edges: change.type === "edge" ? value : edited.edges, type: "diagram" }],
          });
          const part = spec.parts[0];
          if (change.type === "edge" && part?.type === "diagram") state[key] = part.edges;
        } catch (error) {
          if (error instanceof BlockSpecError) throw new ValidationError(error.message, "block.spec");
          throw error;
        }
      }
      const [row] = await tx
        .update(blockStates)
        .set({
          state,
          changes: { ...old.changes, [key]: { by: userId, at: at.toISOString() } },
          rev: old.rev + 1,
          updatedAt: at,
        })
        .where(filter)
        .returning();
      if (!row) throw new NotFoundError("Block not found");
      if (change) {
        const excerpt = excerptOf(a.content, state);
        if (excerpt !== head.excerpt) {
          await tx
            .update(artifacts)
            .set({ excerpt })
            .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId)));
          if (head.inDrive) await enqueueIndex(tx, { orgId, kind: "file", sourceId: artifactId });
        }
      }
      return { channelId: a.channelId, row, canvasId, created, changed: true };
    })
    .catch(async (error: unknown) => {
      await staged?.discard().catch(() => undefined);
      throw error;
    });
  if (!outcome.created) {
    await staged?.discard().catch(() => undefined);
    if (outcome.canvasId) {
      const file = await getArtifact(deps, actor, orgId, outcome.canvasId);
      if (file.kind !== "canvas") throw new NotFoundError("Canvas not found");
    }
  }
  const block = await viewOf(deps.db, artifactId, version, outcome.row);
  if (outcome.changed)
    await publishChannelEvent(deps.pubsub, { type: "block.state", channelId: outcome.channelId, block });
  if (outcome.created) {
    await publishChannelEvent(deps.pubsub, {
      type: "artifact.created",
      channelId: outcome.channelId,
      artifact: outcome.created,
    });
    if (outcome.created.inDrive) await publishListChanged(deps.pubsub, orgId, "artifacts");
  }
  return { block, canvasId: outcome.canvasId };
}

function drawCanvasDiagram(doc: ReturnType<typeof newLiveDoc>, diagram: ReturnType<typeof currentDiagram>) {
  if (!diagram.nodes.length) throw new ValidationError("The diagram has no nodes");
  const nodes = new Map(
    diagram.nodes.map((node) => [
      node.id,
      addShape(
        doc,
        {
          type: "shape",
          kind: node.role === "decision" ? "diamond" : node.role === "step" ? "rect" : "ellipse",
          x: node.x * 10,
          y: node.y * 7,
          w: 180,
          h: 96,
          text: node.label,
          style: { size: 32 },
        },
        null,
      ),
    ]),
  );
  addShape(doc, { type: "text", x: 0, y: -140, w: 680, h: 120, text: diagram.description, style: { size: 32 } }, null);
  // Loops and parallel edges get explicit anchors (ADR 0281), so their lanes are stable whatever the fan
  // heuristics do later; a single edge between two shapes stays anchorless, as documents always were.
  const pairKey = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);
  const groups = new Map<string, number>();
  for (const edge of diagram.edges) {
    const key = pairKey(edge.from, edge.to);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  for (const edge of diagram.edges) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    const key = pairKey(edge.from, edge.to);
    const count = groups.get(key) ?? 1;
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    let anchorFrom: { x: number; y: number } | undefined;
    let anchorTo: { x: number; y: number } | undefined;
    if (edge.from === edge.to) {
      anchorFrom = { x: 1, y: 0.5 };
      anchorTo = { x: 0.5, y: 1 };
    } else if (count > 1) {
      const a = diagram.nodes.find((n) => n.id === edge.from);
      const b = diagram.nodes.find((n) => n.id === edge.to);
      const horizontal = a && b ? Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) : true;
      const step = count > 1 ? Math.min(0.24, 0.7 / (count - 1)) : 0;
      const at = Math.min(0.85, Math.max(0.15, 0.5 + (index - (count - 1) / 2) * step));
      const dirA = a && b ? (horizontal ? (b.x >= a.x ? 1 : 0) : b.y >= a.y ? 1 : 0) : 1;
      anchorFrom = horizontal ? { x: dirA, y: at } : { x: at, y: dirA };
      anchorTo = horizontal ? { x: dirA === 1 ? 0 : 1, y: at } : { x: at, y: dirA === 1 ? 0 : 1 };
    }
    addShape(
      doc,
      {
        type: "arrow",
        from: anchorFrom ? { shape: from, anchor: anchorFrom } : { shape: from },
        to: anchorTo ? { shape: to, anchor: anchorTo } : { shape: to },
        route: "curve",
        label: edge.label,
      },
      null,
    );
  }
}

export function editBlockDiagram(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  name: string,
  change: DiagramChange,
) {
  return changeDiagram(deps, userId, orgId, artifactId, version, name, change);
}

export async function expandBlockDiagram(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  name: string,
) {
  const { block, canvasId } = await changeDiagram(deps, userId, orgId, artifactId, version, name);
  if (!canvasId) throw new NotFoundError("Canvas not found");
  return { block, canvasId };
}

/** The server marks that a button's action ran (`act`), for everyone looking: the button shows it is done. */
export function markBlockActed(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  act: string,
): Promise<BlockStateView> {
  return write(deps, userId, orgId, artifactId, version, { [ACTED_STATE]: true }, undefined, act);
}

/**
 * How long a step of the pipeline may hold the block (`pendingKey`) before another request takes over: a server that
 * stopped in the middle of one never leaves the block busy for good.
 */
export const PIPELINE_PENDING_MS = 5 * 60_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * When the running step took the block, as kept beside `pendingKey`. A hold with no readable time (a row written
 * before it was kept, or a broken one) reads as long gone, so it never keeps the block busy for good.
 */
function pendingSince(state: Record<string, unknown>): number | null {
  const raw = state[PIPELINE_STATE];
  if (!isObject(raw) || typeof raw.pendingKey !== "string") return null;
  const at = typeof raw.pendingAt === "string" ? Date.parse(raw.pendingAt) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
}

/** Whether a request other than `key` holds the block now, within `PIPELINE_PENDING_MS`. */
function heldByAnother(state: Record<string, unknown>, current: PersistedPipelineState | null, key?: string) {
  if (!current?.pendingKey || current.pendingKey === key) return false;
  const since = pendingSince(state);
  return since !== null && Date.now() - since < PIPELINE_PENDING_MS;
}

/** The pipeline as the server writes it: what `readPipelineState` reads, and the request that approved it. */
type StoredPipeline = PersistedPipelineState & { approveKey?: string | null };

/**
 * The pipeline as it is stored: `next`, with the time its running step took the block (`pendingAt`) kept while that
 * step still holds it, set when a new one takes it and dropped once none does, and the approving request's key kept
 * until another approval replaces it.
 */
function storedPipeline(old: Record<string, unknown>, next: StoredPipeline, at: string) {
  const was = isObject(old[PIPELINE_STATE]) ? (old[PIPELINE_STATE] as Record<string, unknown>) : {};
  const { approveKey, ...rest } = next;
  const key = approveKey === undefined ? (typeof was.approveKey === "string" ? was.approveKey : null) : approveKey;
  const kept = key ? { ...rest, approveKey: key } : rest;
  if (!next.pendingKey) {
    const { pendingKey: _key, ...free } = kept;
    return free;
  }
  const pendingAt = was.pendingKey === next.pendingKey && typeof was.pendingAt === "string" ? was.pendingAt : at;
  return { ...kept, pendingAt };
}

const stateBytes = (state: Record<string, unknown>) => JSON.stringify(state).length;

/**
 * The server's own record made to fit `BLOCK_STATE_BYTES` beside what people set: older executions go first, then
 * the newest one's list of cards is shortened, then the names it repeats. A step already done is always recorded;
 * when people's values alone fill the block, the smallest record is kept even past the cap, since dropping it would
 * lose what was made.
 */
function fitPipeline(old: Record<string, unknown>, next: StoredPipeline, at: string): Record<string, unknown> {
  const withPipe = (pipe: StoredPipeline) => ({ ...old, [PIPELINE_STATE]: storedPipeline(old, pipe, at) });
  let pipe: StoredPipeline = { ...next, executions: [...next.executions] };
  let state = withPipe(pipe);
  while (stateBytes(state) > BLOCK_STATE_BYTES && pipe.executions.length > 1) {
    pipe = { ...pipe, executions: pipe.executions.slice(1) };
    state = withPipe(pipe);
  }
  const newest = pipe.executions.at(-1);
  const shrinkNewest = (cards: NonNullable<PersistedPipelineExecution["createdCards"]>) => {
    if (!newest) return;
    pipe = { ...pipe, executions: [...pipe.executions.slice(0, -1), { ...newest, createdCards: cards }] };
    state = withPipe(pipe);
  };
  if (stateBytes(state) > BLOCK_STATE_BYTES && newest?.createdCards?.length) {
    shrinkNewest(newest.createdCards.map((c) => ({ cardId: c.cardId, title: c.title.slice(0, 40) })));
    let cards = pipe.executions.at(-1)?.createdCards ?? [];
    while (stateBytes(state) > BLOCK_STATE_BYTES && cards.length > 0) {
      cards = cards.slice(0, Math.floor(cards.length / 2));
      shrinkNewest(cards);
    }
  }
  if (stateBytes(state) > BLOCK_STATE_BYTES) {
    const { approvedLabel: _l, approvedByName: _n, listName: _ln, agentName: _an, ...lean } = pipe;
    state = withPipe({ ...lean, executions: pipe.executions.slice(-1) });
  }
  return state;
}

/**
 * Changes the block's pipeline on its locked row: `decide` reads what is there and answers the next pipeline (null:
 * nothing changes) and what to hand back. A change goes up one `rev` and reaches everyone looking (`block.state`).
 * The record is the server's own and bounded, so it is made to fit the block (`fitPipeline`), never refused: a hold
 * that couldn't be written, or given back, would keep the block busy, and a step already done would go unrecorded.
 */
async function onPipelineRow<T>(
  deps: ArtifactDeps,
  orgId: string,
  artifactId: string,
  channelId: string,
  version: number,
  by: string | null,
  decide: (
    current: PersistedPipelineState | null,
    state: Record<string, unknown>,
  ) => { next: StoredPipeline | null; result: T },
): Promise<{ block: BlockStateView; result: T; changed: boolean }> {
  const at = new Date().toISOString();
  const out = await deps.db.transaction(async (tx) => {
    await tx
      .insert(blockStates)
      .values({ artifactId, version, orgId })
      .onConflictDoNothing({ target: [blockStates.artifactId, blockStates.version] });
    const [old] = await tx
      .select()
      .from(blockStates)
      .where(
        and(eq(blockStates.artifactId, artifactId), eq(blockStates.version, version), eq(blockStates.orgId, orgId)),
      )
      .for("update");
    if (!old) throw new NotFoundError("Block not found");
    const { next, result } = decide(readPipelineState(old.state), old.state);
    if (!next) return { row: old, result, changed: false };
    const state = fitPipeline(old.state, next, at);
    const changes = by ? { ...old.changes, [PIPELINE_STATE]: { by, at } } : old.changes;
    const [row] = await tx
      .update(blockStates)
      .set({ state, changes, rev: old.rev + 1, updatedAt: new Date(at) })
      .where(and(eq(blockStates.artifactId, artifactId), eq(blockStates.version, version)))
      .returning();
    return { row, result, changed: true };
  });
  const block = await viewOf(deps.db, artifactId, version, out.row);
  if (out.changed) await publishChannelEvent(deps.pubsub, { type: "block.state", channelId, block });
  return { block, result: out.result, changed: out.changed };
}

/** The block a person may move on its way: they see its conversation and may post there. */
async function pipelineBlockFor(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
) {
  const a = await blockFor(deps, userId, orgId, artifactId, version);
  refuseAppView(a.content);
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, a.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  return a;
}

/**
 * The server writes a block's way through the pipeline (`PIPELINE_STATE`, docs/adr/doug-0152-jev-content-pipeline.md)
 * as `userId`'s change: `updater` gets what is kept now (null: nothing yet) and answers the whole next one.
 */
export async function writeBlockPipeline(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  updater: (current: PersistedPipelineState | null) => PersistedPipelineState,
): Promise<BlockStateView> {
  const a = await pipelineBlockFor(deps, userId, orgId, artifactId, version);
  const { block } = await onPipelineRow(deps, orgId, artifactId, a.channelId, version, userId, (current) => ({
    next: updater(current),
    result: null,
  }));
  return block;
}

/** The request that approved the block last (`markPipelineApproved`), or null. */
export function pipelineApproveKey(state: Record<string, unknown>): string | null {
  const raw = state[PIPELINE_STATE];
  return isObject(raw) && typeof raw.approveKey === "string" ? raw.approveKey : null;
}

/**
 * A person approved the block from one of its buttons (`clientRequestId`): `approve` answers the pipeline that
 * keeps it, written at once on the locked row. The same request again changes nothing and says so (`repeated`), so
 * a retried press never moves the block on twice.
 */
export async function markPipelineApproved(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  clientRequestId: string,
  approve: (current: PersistedPipelineState | null) => PersistedPipelineState,
): Promise<{ block: BlockStateView; repeated: boolean }> {
  const a = await pipelineBlockFor(deps, userId, orgId, artifactId, version);
  const { block, changed } = await onPipelineRow(
    deps,
    orgId,
    artifactId,
    a.channelId,
    version,
    userId,
    (current, state) =>
      pipelineApproveKey(state) === clientRequestId && current
        ? { next: null, result: null }
        : { next: { ...approve(current), approveKey: clientRequestId }, result: null },
  );
  return { block, repeated: !changed };
}

/** A step of the pipeline taken for one request, or the request done before (nothing done again). */
export type PipelineClaim =
  | { status: "claimed"; block: BlockStateView }
  | { status: "deduplicated"; execution: PersistedPipelineExecution; block: BlockStateView };

/**
 * Takes the block for one request's step (`clientRequestId`), on its locked row: a request already done answers what
 * it did, untouched, unless it was another step (`pipeline.conflict`); another request still running refuses
 * (`pipeline.busy`), unless it held the block past `PIPELINE_PENDING_MS`. `finishPipelineExecution` or
 * `releasePipelineExecution` gives the block back.
 */
export async function claimPipelineExecution(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  clientRequestId: string,
  action: PipelineAction,
  fallbackKind: ContentKind,
  fallbackStage: PipelineStage,
): Promise<PipelineClaim> {
  const a = await pipelineBlockFor(deps, userId, orgId, artifactId, version);
  const { block, result } = await onPipelineRow(
    deps,
    orgId,
    artifactId,
    a.channelId,
    version,
    userId,
    (current, state): { next: PersistedPipelineState | null; result: PersistedPipelineExecution | null } => {
      const done = current?.executions.find((e) => e.clientRequestId === clientRequestId);
      if (done) {
        if (done.action !== action) {
          throw new ConflictError("This request was already used for another step", "pipeline.conflict");
        }
        return { next: null, result: done };
      }
      if (heldByAnother(state, current)) throw new ConflictError("This step is already running", "pipeline.busy");
      const base: PersistedPipelineState = current ?? {
        contentKind: fallbackKind,
        stage: fallbackStage,
        executions: [],
      };
      return { next: { ...base, pendingKey: clientRequestId }, result: null };
    },
  );
  return result ? { status: "deduplicated", execution: result, block } : { status: "claimed", block };
}

/**
 * The step done: the block keeps what `updater` says happened and is given back (`pendingKey` cleared), unless a
 * request other than `clientRequestId` took it in the meantime (this one held it past `PIPELINE_PENDING_MS`), whose
 * hold stays. The record always fits the block (`fitPipeline`): what was made is never lost to its size.
 */
export async function finishPipelineExecution(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version: number,
  updater: (current: PersistedPipelineState | null) => PersistedPipelineState,
  clientRequestId?: string,
): Promise<BlockStateView> {
  const a = await pipelineBlockFor(deps, userId, orgId, artifactId, version);
  const { block } = await onPipelineRow(deps, orgId, artifactId, a.channelId, version, userId, (current, state) => ({
    next: {
      ...updater(current),
      pendingKey: clientRequestId && heldByAnother(state, current, clientRequestId) ? current?.pendingKey : null,
    },
    result: null,
  }));
  return block;
}

/** The step failed: the block is given back when that request still holds it, so the same request can try again. */
export async function releasePipelineExecution(
  deps: ArtifactDeps,
  orgId: string,
  artifactId: string,
  version: number,
  clientRequestId: string,
): Promise<void> {
  const [row] = await deps.db
    .select({ channelId: artifacts.channelId })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId)));
  if (!row?.channelId) return;
  await onPipelineRow(deps, orgId, artifactId, row.channelId, version, null, (current) => ({
    next: current?.pendingKey === clientRequestId ? { ...current, pendingKey: null } : null,
    result: null,
  }));
}

/** A uniform pick in [0, n), from the system's random source. */
export function fairIndex(n: number, random: (buf: Uint32Array) => Uint32Array = (b) => crypto.getRandomValues(b)) {
  // Values past the last whole multiple of n are drawn again, so no option comes up more often than another.
  const limit = 2 ** 32 - (2 ** 32 % n);
  const buf = new Uint32Array(1);
  for (;;) {
    const x = random(buf)[0] ?? 0;
    if (x < limit) return x % n;
  }
}

/**
 * A random pick for a block, made once on the server: the page asks, the server draws among `options` and everyone
 * sees the same one arrive. The agent reads that it was drawn, by whom, and among how many.
 */
export async function drawBlock(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: { version: number; name: string; options: (string | number)[] },
): Promise<BlockStateView> {
  const { options } = input;
  if (options.length < 2 || options.length > DRAW_OPTIONS) {
    throw new ValidationError(`A draw takes 2 to ${DRAW_OPTIONS} options`);
  }
  if (options.some((o) => String(o).length > OPTION_CHARS)) throw new ValidationError("An option is too long");
  const picked = options[fairIndex(options.length)];
  return write(deps, userId, orgId, artifactId, input.version, { [input.name]: picked }, options.length);
}

/** Longest state a model reads per block. */
const STATE_FOR_MODEL = 2000;
/** Longest text of one result the agent reads. */
const SHOWN_TEXT = 200;

/** A block's parts at a version, for what it shows (`blockSpecAt`). */
export type BlockSpecReader = (orgId: string, artifactId: string, version: number) => Promise<BlockSpec | null>;

/**
 * What a block shows from its state: the values its formulas give (a margin, a total), the way everyone sees them.
 * Only plain values: lists (a chart's points) follow from the state and the block the agent wrote.
 */
export function blockShows(spec: BlockSpec, state: Record<string, unknown>): Record<string, Value> {
  const { values } = viewBlock(compileBlock(spec), state, { locale: "en", thousand: "k" });
  const out: Record<string, Value> = {};
  for (const name of Object.keys(spec.compute ?? {})) {
    const v = values[name];
    if (typeof v === "number") out[name] = Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
    else if (typeof v === "string") out[name] = v.slice(0, SHOWN_TEXT);
    else if (typeof v === "boolean" || v === null) out[name] = v ?? null;
  }
  return out;
}

/**
 * What people left in the blocks of a conversation, by the message that showed each (`meta.artifacts`): one line the
 * agent reads after that message. The values are what a page set, so they come as outside data.
 */
export async function blockStateNotes(
  db: Database,
  orgId: string,
  history: { id: string; meta?: Record<string, unknown> | null }[],
  zone?: string,
  specAt?: BlockSpecReader,
): Promise<Map<string, string>> {
  const shown = new Map<string, { messageId: string; version: number }[]>();
  for (const m of history) {
    const files = m.meta?.artifacts;
    if (!Array.isArray(files)) continue;
    for (const f of files as { id?: unknown; version?: unknown }[]) {
      if (typeof f?.id !== "string" || typeof f.version !== "number") continue;
      shown.set(f.id, [...(shown.get(f.id) ?? []), { messageId: m.id, version: f.version }]);
    }
  }
  const notes = new Map<string, string>();
  if (shown.size === 0) return notes;
  const rows = await db
    .select({ row: blockStates, title: artifacts.title })
    .from(blockStates)
    .innerJoin(artifacts, eq(artifacts.id, blockStates.artifactId))
    .where(
      and(
        eq(blockStates.orgId, orgId),
        inArray(blockStates.artifactId, [...shown.keys()]),
        isNull(artifacts.deletedAt),
      ),
    );
  const names = await namesOf(db, [...new Set(rows.flatMap((r) => Object.values(r.row.changes).map((c) => c.by)))]);
  for (const { row, title } of rows) {
    if (row.rev === 0) continue;
    const where = shown.get(row.artifactId)?.find((s) => s.version === row.version);
    if (!where) continue;
    const view: BlockStateView = {
      id: row.artifactId,
      version: row.version,
      state: row.state,
      changes: Object.fromEntries(
        Object.entries(row.changes).map(([k, c]) => [k, { ...c, name: names.get(c.by) ?? "someone" }]),
      ),
      rev: row.rev,
    };
    const spec = specAt ? await specAt(orgId, row.artifactId, row.version).catch(() => null) : null;
    const text = blockStateText(title, view, zone, spec ? blockShows(spec, row.state) : undefined);
    notes.set(where.messageId, notes.has(where.messageId) ? `${notes.get(where.messageId)}\n${text}` : text);
  }
  return notes;
}

/**
 * How the agent reads a block's state. Everything people could have written (values, their names, who set them, the
 * names around its pipeline) sits inside the outside-data envelope; only our own words, the block's title, which the
 * agent wrote, and the pipeline's listed words and ids (`pipelineLine`) are outside it.
 */
export function blockStateText(
  title: string,
  block: BlockStateView,
  zone?: string,
  shows?: Record<string, Value>,
): string {
  const time = (iso: string) =>
    new Date(iso).toLocaleString("en-GB", { timeZone: zone, dateStyle: "short", timeStyle: "short" });
  const set = Object.fromEntries(
    Object.entries(block.changes)
      .filter(([key]) => key !== PIPELINE_STATE)
      .map(([key, c]) => [
        key,
        { by: c.name || "someone", at: time(c.at), ...(c.drawn ? { drawnAmong: c.drawn } : {}) },
      ]),
  );
  const computed = shows && Object.keys(shows).length > 0;
  // The pipeline is the server's own record: the agent reads it below in our words, not among the values.
  const pipe = readPipelineState(block.state);
  const values = Object.fromEntries(Object.entries(block.state).filter(([key]) => key !== PIPELINE_STATE));
  return `[Block "${neutralizeUntrusted(title)}" (block ${block.id}) as it is now, the same for everyone who opens it. "values" is what it holds; ${computed ? '"shows" is what your formulas give from them, as everyone sees it; ' : ""}"set" is who set each value last, and "drawnAmong" marks a value the app drew at random on the server among that many options: fair, and the same for everyone.]\n${untrustedBlock(
    `block ${title}`,
    JSON.stringify(computed ? { values, shows, set } : { values, set }),
    STATE_FOR_MODEL,
  )}${pipe ? `\n${pipelineLine(pipe)}${pipelineNamesBlock(pipe)}` : ""}`;
}

/** An id or a word the server wrote itself, safe to read outside the outside-data envelope. */
const SAFE_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;
const safe = (v: string | null | undefined): v is string => typeof v === "string" && SAFE_TOKEN.test(v);

/** Longest name (a list's, an agent's) the pipeline's details carry. */
const PIPELINE_NAME_CHARS = 80;

/**
 * The block's way to Gestão in one line (docs/adr/doug-0152-jev-content-pipeline.md): its stage, whether it was
 * approved, whether the person is choosing the next step in the panel under it, and the card, client, task and
 * client post it is tied to. Only listed words and ids that pass `SAFE_TOKEN` go in it, so nobody's words can pose
 * as ours here; names people gave go in `pipelineNamesBlock`, inside the outside-data envelope.
 */
export function pipelineLine(pipe: PersistedPipelineState): string {
  const parts = [
    `stage=${pipe.stage}`,
    pipe.approvedAt ? "approved" : "",
    pipe.awaitingNextStep ? "awaiting_next_step_panel" : "",
    safe(pipe.cardId) ? `card=${pipe.cardId}` : "",
    safe(pipe.client) ? `client=${pipe.client}` : "",
    typeof pipe.taskNumber === "number" && Number.isFinite(pipe.taskNumber) ? `task=#${pipe.taskNumber}` : "",
    safe(pipe.postId) ? `portal_post=${pipe.postId}` : "",
  ];
  return `[Pipeline: ${parts.filter(Boolean).join(", ")}]`;
}

/**
 * The names around the block's way to Gestão (the plan list's, the producer's, and any id that isn't one of ours),
 * as outside data: people named them, so they never sit beside our own words. Empty when there are none.
 */
export function pipelineNamesBlock(pipe: PersistedPipelineState): string {
  const name = (v: string) => v.replace(/\s+/g, " ").trim().slice(0, PIPELINE_NAME_CHARS);
  const details: Record<string, string> = {};
  if (pipe.listName) details.list = name(pipe.listName);
  if (pipe.agentName) details.assigned = name(pipe.agentName);
  for (const key of ["client", "cardId", "postId"] as const) {
    const v = pipe[key];
    if (v && !safe(v)) details[key] = name(v);
  }
  if (Object.keys(details).length === 0) return "";
  return `\n${untrustedBlock("pipeline details", JSON.stringify(details), 400)}`;
}
