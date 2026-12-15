import { and, type Database, desc, eq, gt, inArray, isNotNull, isNull, or, schema } from "@talos/db";
import { diagramCanvasKey } from "@talos/ui/blocks/spec";
import { getAgent } from "./agents";
import { publishApproval } from "./approvals";
import { type ArtifactDeps, getArtifact } from "./artifacts";
import { canTalkTo, speakerOf } from "./audience";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { type DiagramSimulationInput, diagramSimulationGraph } from "./block-state";
import { sha256 } from "./crypto";
import { simulateDiagramFlow } from "./diagram-flow";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishListChanged } from "./events";
import { checkTarget, createRoutine, type RoutineDeps, requireRoutineManager } from "./routines";
import { actionHash } from "./tools/gateway";
import { canonicalJson } from "./tools/json-schema";
import { toolPolicy } from "./tools/run-policy";
import { freshGrantedKeys, toolAccess } from "./tools/scopes";

const { approvals, artifacts, blockStates, diagramFlowProposals, routines } = schema;
export const DIAGRAM_FLOW_APPROVAL = "activate_diagram_flow";
type Proposal = typeof diagramFlowProposals.$inferSelect;

export async function assertFlowRevision(
  db: Database,
  p: Pick<Proposal, "orgId" | "artifactId" | "version" | "revision" | "name" | "channelId" | "threadId">,
) {
  const [head] = await db
    .select({
      version: artifacts.currentVersion,
      channelId: artifacts.channelId,
      threadId: artifacts.threadId,
    })
    .from(artifacts)
    .where(and(eq(artifacts.id, p.artifactId), eq(artifacts.orgId, p.orgId), isNull(artifacts.deletedAt)))
    .for("update");
  if (head?.version !== p.version || head.channelId !== p.channelId || head.threadId !== p.threadId) {
    throw new ConflictError("This diagram has changed", "block.revision_conflict");
  }
  await db
    .insert(blockStates)
    .values({ orgId: p.orgId, artifactId: p.artifactId, version: p.version })
    .onConflictDoNothing();
  const [state] = await db
    .select({ rev: blockStates.rev, state: blockStates.state })
    .from(blockStates)
    .where(
      and(eq(blockStates.artifactId, p.artifactId), eq(blockStates.orgId, p.orgId), eq(blockStates.version, p.version)),
    )
    .for("update");
  if (state?.rev !== p.revision || state.state[diagramCanvasKey(p.name)]) {
    throw new ConflictError("This diagram has changed", "block.revision_conflict");
  }
}

export async function assertFlowApprovalCurrent(db: Database, approvalId: string, orgId: string) {
  const [p] = await db
    .select()
    .from(diagramFlowProposals)
    .where(and(eq(diagramFlowProposals.approvalId, approvalId), eq(diagramFlowProposals.orgId, orgId)));
  if (!p) throw new NotFoundError("Flow proposal not found");
  await assertFlowRevision(db, p);
}

export async function readFlowStock(
  deps: ArtifactDeps,
  p: Pick<Proposal, "orgId" | "stockArtifactId" | "agentId" | "channelId" | "threadId">,
  userId: string,
) {
  const tool = { name: "read_artifact", scope: "drive:read" };
  const access = toolAccess(await freshGrantedKeys(deps.db, p.orgId, p.agentId), tool);
  if (
    (access !== "granted" && access !== "inherited") ||
    toolPolicy({ kind: "routine", personId: null, brief: null }, tool).action !== "allow"
  )
    throw new ForbiddenError("The agent cannot read Drive stock");
  const person = await getArtifact(deps, { type: "person", userId }, p.orgId, p.stockArtifactId);
  if (!person.inDrive || person.content.kind !== "table") throw new ValidationError("Choose a Drive table");
  const table = await getArtifact(
    deps,
    {
      type: "agent",
      agentId: p.agentId,
      channelId: p.channelId,
      threadId: p.threadId,
    },
    p.orgId,
    p.stockArtifactId,
    person.version,
  );
  if (table.content.kind !== "table" || table.version !== person.version || !table.inDrive)
    throw new ConflictError("The stock table has changed");
  const { columns, rows } = table.content;
  const sku = columns.indexOf("sku");
  const quantity = columns.indexOf("quantity");
  if (sku < 0 || quantity < 0 || columns.lastIndexOf("sku") !== sku || columns.lastIndexOf("quantity") !== quantity)
    throw new ValidationError("The table must have unique sku and quantity columns", "diagram.stock_schema");
  const stock = new Map<string, number>();
  for (const row of rows) {
    const key = row[sku];
    const value = row[quantity];
    if (
      !key ||
      !/^[a-z0-9_]{1,32}$/i.test(key) ||
      !value ||
      !/^\d{1,6}$/.test(value) ||
      Number(value) > 100_000 ||
      stock.has(key)
    )
      throw new ValidationError("Invalid or duplicate SKU or quantity in stock table", "diagram.stock_schema");
    stock.set(key, Number(value));
  }
  return { stock, version: table.version };
}

export function flowApprovalParams(
  p: Pick<
    Proposal,
    "id" | "artifactId" | "version" | "revision" | "name" | "graphHash" | "stockArtifactId" | "channelId" | "threadId"
  >,
) {
  return {
    proposalId: p.id,
    artifactId: p.artifactId,
    version: p.version,
    revision: p.revision,
    diagram: p.name,
    graphHash: p.graphHash,
    stockArtifactId: p.stockArtifactId,
    channelId: p.channelId,
    threadId: p.threadId,
  };
}

export async function proposeDiagramFlow(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: DiagramSimulationInput & { stockArtifactId: string },
) {
  const { block, graph } = await diagramSimulationGraph(deps, userId, orgId, artifactId, input);
  if (block.createdBy.type !== "agent") throw new ForbiddenError();
  const agentId = block.createdBy.id;
  const member = await requireRoutineManager(deps.db, userId, orgId, agentId);
  const agent = await getAgent(deps.db, orgId, agentId);
  if (!agent || agent.archivedAt || !canTalkTo(agent, userId, speakerOf(member))) throw new ForbiddenError();
  const p = {
    id: Bun.randomUUIDv7(),
    approvalId: Bun.randomUUIDv7(),
    orgId,
    artifactId,
    version: input.version,
    revision: input.rev,
    name: input.name,
    channelId: block.channelId,
    threadId: block.threadId,
    graphHash: sha256(canonicalJson(graph)),
    graph,
    stockArtifactId: input.stockArtifactId,
    agentId,
    requestedBy: userId,
  };
  simulateDiagramFlow(graph, input.sample);
  await checkTarget(
    deps.db,
    orgId,
    agentId,
    { type: "conversation", channelId: p.channelId, threadId: p.threadId },
    userId,
  );
  await readFlowStock(deps, p, userId);
  const scope = "write";
  const params = flowApprovalParams(p);
  const approval = await deps.db.transaction(async (tx) => {
    await assertFlowRevision(tx, p);
    await tx.insert(diagramFlowProposals).values(p);
    const [row] = await tx
      .insert(approvals)
      .values({
        id: p.approvalId,
        orgId,
        agentId,
        channelId: p.channelId,
        threadRootId: p.threadId ?? p.channelId,
        toolUseId: p.id,
        tool: DIAGRAM_FLOW_APPROVAL,
        scope,
        params,
        actionHash: actionHash({ tool: DIAGRAM_FLOW_APPROVAL, scope, connectionId: null, params }),
        title: "Ativar fluxo de pedidos · Activate order flow",
        detail: `${input.name} · v${p.version}/r${p.revision} · ${p.graphHash.slice(0, 12)}`,
        why: "Review the frozen graph and its Drive stock source before activating.",
        ownerUserId: agent.ownerUserId,
        requestedByUserId: userId,
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
      })
      .returning();
    if (!row) throw new Error("Flow approval insert returned nothing");
    await recordAudit(tx, {
      orgId,
      ...actingFor(userId),
      action: "diagram_flow.proposed",
      target: { type: "approval", id: row.id },
      details: params,
    });
    return row;
  });
  await publishApproval(deps, approval, "approval.created");
  return { id: p.id, approvalId: p.approvalId, graphHash: p.graphHash };
}

export async function diagramFlowProposalOf(db: Database, orgId: string, routineId: string) {
  const [p] = await db
    .select()
    .from(diagramFlowProposals)
    .where(and(eq(diagramFlowProposals.orgId, orgId), eq(diagramFlowProposals.routineId, routineId)));
  return p;
}

export async function currentDiagramFlowProposal(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: Pick<DiagramSimulationInput, "version" | "rev" | "name">,
) {
  await getArtifact(deps, { type: "person", userId }, orgId, artifactId, input.version);
  const [current] = await deps.db
    .select({
      id: diagramFlowProposals.id,
      approvalId: diagramFlowProposals.approvalId,
      graphHash: diagramFlowProposals.graphHash,
      routineId: diagramFlowProposals.routineId,
    })
    .from(diagramFlowProposals)
    .innerJoin(approvals, and(eq(approvals.id, diagramFlowProposals.approvalId), eq(approvals.orgId, orgId)))
    .leftJoin(
      routines,
      and(eq(routines.id, diagramFlowProposals.routineId), eq(routines.orgId, orgId), isNull(routines.deletedAt)),
    )
    .where(
      and(
        eq(diagramFlowProposals.orgId, orgId),
        eq(diagramFlowProposals.requestedBy, userId),
        eq(diagramFlowProposals.artifactId, artifactId),
        eq(diagramFlowProposals.version, input.version),
        eq(diagramFlowProposals.revision, input.rev),
        eq(diagramFlowProposals.name, input.name),
        or(
          isNotNull(routines.id),
          and(
            isNull(diagramFlowProposals.routineId),
            isNull(approvals.executedAt),
            inArray(approvals.status, ["pending", "approved"]),
            gt(approvals.expiresAt, new Date()),
          ),
        ),
      ),
    )
    .orderBy(desc(diagramFlowProposals.createdAt), desc(diagramFlowProposals.id))
    .limit(1);
  return current ?? null;
}

async function proposalOf(db: Database, orgId: string, artifactId: string, id: string) {
  const [p] = await db
    .select()
    .from(diagramFlowProposals)
    .where(
      and(
        eq(diagramFlowProposals.orgId, orgId),
        eq(diagramFlowProposals.artifactId, artifactId),
        eq(diagramFlowProposals.id, id),
      ),
    );
  if (!p) throw new NotFoundError("Flow proposal not found");
  return p;
}

async function requireLiveFlowRoutine(db: Database, orgId: string, routineId: string) {
  const [routine] = await db
    .select({ id: routines.id })
    .from(routines)
    .where(and(eq(routines.id, routineId), eq(routines.orgId, orgId), isNull(routines.deletedAt)));
  if (!routine) throw new NotFoundError("Routine not found");
  return routine.id;
}

export async function activateDiagramFlow(
  deps: ArtifactDeps & RoutineDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  id: string,
) {
  const p = await proposalOf(deps.db, orgId, artifactId, id);
  if (p.requestedBy !== userId) throw new ForbiddenError();
  await requireRoutineManager(deps.db, userId, orgId, p.agentId);
  if (p.routineId) return { routineId: await requireLiveFlowRoutine(deps.db, orgId, p.routineId) };
  await getArtifact(deps, { type: "person", userId }, orgId, artifactId, p.version);
  await readFlowStock(deps, p, userId);
  const result = await deps.db.transaction(async (tx) => {
    const [approval] = await tx
      .select()
      .from(approvals)
      .where(and(eq(approvals.orgId, orgId), eq(approvals.id, p.approvalId)))
      .for("update");
    const current = await proposalOf(tx, orgId, artifactId, id);
    if (current.routineId) {
      return { routineId: await requireLiveFlowRoutine(tx, orgId, current.routineId), created: false };
    }
    await assertFlowRevision(tx, p);
    const hash = actionHash({
      tool: DIAGRAM_FLOW_APPROVAL,
      scope: "write",
      connectionId: null,
      params: flowApprovalParams(p),
    });
    if (
      approval?.status !== "approved" ||
      approval.executedAt ||
      approval.expiresAt <= new Date() ||
      !approval.decidedByUserId ||
      approval.actionHash !== hash ||
      approval.tool !== DIAGRAM_FLOW_APPROVAL ||
      p.graphHash !== sha256(canonicalJson(p.graph))
    )
      throw new ConflictError("Approve this frozen proposal before activating", "diagram.approval_required");
    const routine = await createRoutine(
      { ...deps, db: tx },
      userId,
      orgId,
      {
        agentId: p.agentId,
        target: { type: "conversation", channelId: p.channelId, threadId: p.threadId },
        trigger: { type: "webhook", methods: ["POST"] },
        name: p.name,
        prompt: "Typed diagram flow",
        access: "read",
      },
      { publish: false },
    );
    await tx.update(diagramFlowProposals).set({ routineId: routine.id }).where(eq(diagramFlowProposals.id, p.id));
    await tx.update(approvals).set({ executedAt: new Date() }).where(eq(approvals.id, p.approvalId));
    return { routineId: routine.id, created: true };
  });
  if (result.created) await publishListChanged(deps.pubsub, orgId, "routines");
  return { routineId: result.routineId };
}
