import { ApprovalPortalError, createFfmpegVideoCopies } from "@dougbot/adapters";
import {
  approveBlockPipeline,
  type ContentPipelineDeps,
  executeBlockPipeline,
  orchestrateBlockNextStep,
} from "@dougbot/engine/content-pipeline";
import { CONTENT_KINDS, PIPELINE_ACTIONS, PIPELINE_STAGES } from "@dougbot/ui/blocks/pipeline";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiError, errorResponse } from "../../http/errors";
import { BlockState } from "./artifacts";
import { type AppDeps, body, createAppRouter, errors, json, requireSession, security } from "./context";
import { PORTAL_SENDS_PER_PERSON } from "./portal";

const tags = ["Artifacts"];

const Params = z.object({
  orgId: z.uuid().openapi({ param: { name: "orgId", in: "path" } }),
  artifactId: z.uuid().openapi({ param: { name: "artifactId", in: "path" } }),
});

/** The same ids either portal mints (`c-…`, `l-…`) or the server's own portal's UUIDs (ADR 9001, doug-0031). */
const portalId = (prefix: string) =>
  z
    .string()
    .regex(
      new RegExp(`^(?:${prefix}-[0-9a-f]{6,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`, "i"),
    );
const ClientId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const RequestId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,80}$/)
  .openapi({ description: "Made by the app for one press: the same id twice does the step once." });
const PostType = z.enum(["reel", "carousel", "image", "story"]);
const Action = z.enum(PIPELINE_ACTIONS);
const Stage = z.enum(PIPELINE_STAGES);
const Kind = z.enum(CONTENT_KINDS);
const Source = z.enum(["jev", "llm", "rules"]);

const Execution = z
  .object({
    id: z.string(),
    clientRequestId: z.string().optional(),
    action: Action,
    cardId: z.string().nullable().optional(),
    client: z.string().nullable().optional(),
    listId: z.string().nullable().optional(),
    listName: z.string().nullable().optional(),
    taskId: z.string().nullable().optional(),
    taskNumber: z.number().nullable().optional(),
    agentId: z.string().nullable().optional(),
    agentName: z.string().nullable().optional(),
    postId: z.string().nullable().optional(),
    filesCount: z.number().optional(),
    createdCards: z
      .array(
        z.object({
          cardId: z.string(),
          title: z.string(),
          listName: z.string().nullable().optional(),
          agentName: z.string().nullable().optional(),
        }),
      )
      .optional(),
    at: z.string(),
    by: z.string(),
    byName: z.string().optional(),
  })
  .openapi("BlockPipelineExecution");

const Persisted = z
  .object({
    contentKind: Kind,
    stage: Stage,
    approvedAt: z.string().nullable().optional(),
    approvedBy: z.string().nullable().optional(),
    approvedByName: z.string().nullable().optional(),
    approvedLabel: z.string().nullable().optional(),
    awaitingNextStep: z.boolean().optional(),
    cardId: z.string().nullable().optional(),
    client: z.string().nullable().optional(),
    listId: z.string().nullable().optional(),
    listName: z.string().nullable().optional(),
    taskId: z.string().nullable().optional(),
    taskNumber: z.number().nullable().optional(),
    agentId: z.string().nullable().optional(),
    agentName: z.string().nullable().optional(),
    postId: z.string().nullable().optional(),
    pendingKey: z.string().nullable().optional(),
    lastSource: Source.optional(),
    lastConfidence: z.number().optional(),
    executions: z.array(Execution),
  })
  .openapi("BlockPipelineState");

const LinkedCard = z
  .object({
    id: z.string(),
    client: z.string(),
    title: z.string(),
    type: PostType,
    state: z.enum(["todo", "doing"]),
    listId: z.string().nullable(),
    listName: z.string().nullable(),
    produceOn: z.string().nullable(),
    date: z.string().nullable(),
    taskId: z.string().nullable(),
    taskNumber: z.number().nullable(),
    memberIds: z.array(z.string()),
    filesCount: z.number(),
    itemId: z.string().nullable(),
  })
  .openapi("BlockPipelineLinkedCard");

const Plan = z
  .object({
    artifactId: z.string(),
    version: z.number(),
    applicable: z.boolean().openapi({ description: "False: the block holds no content to produce (no panel)." }),
    contentKind: Kind,
    stage: Stage,
    approved: z.boolean(),
    approvedAt: z.string().nullable(),
    approvedByName: z.string().nullable(),
    portalEnabled: z.boolean(),
    canAssignWork: z.boolean(),
    steps: z.array(
      z.object({
        id: Stage,
        label: z.string(),
        status: z.enum(["done", "current", "upcoming"]),
        ownerHint: z.string().optional(),
      }),
    ),
    recommendation: z.object({
      action: Action,
      agentId: z.string().nullable(),
      agentName: z.string().nullable(),
      agentHandle: z.string().nullable(),
      client: z.string().nullable(),
      clientName: z.string().nullable(),
      listId: z.string().nullable(),
      listName: z.string().nullable(),
      cardId: z.string().nullable(),
      headline: z.string(),
      reason: z.string(),
      ctaLabel: z.string(),
      secondaryAction: Action.nullable(),
      secondaryLabel: z.string().nullable(),
      source: Source.openapi({
        description: "Who decided: Jev, the workspace's model, or the rules when neither answered.",
      }),
      confidence: z.number(),
      latencyMs: z.number(),
    }),
    cardPreview: z.object({
      title: z.string(),
      type: PostType,
      caption: z.string(),
      descriptionPreview: z.string(),
      slidesCount: z.number(),
      scenesCount: z.number(),
      hasArtNotes: z.boolean(),
    }),
    linkedCard: LinkedCard.nullable(),
    options: z.object({
      agents: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          handle: z.string(),
          role: z.string(),
          line: z.string(),
          houseTemplate: z.string().nullable(),
          look: z.object({ color: z.string(), eyes: z.string(), accessory: z.string() }).nullable(),
          suggestedReason: z.string().nullable().optional(),
        }),
      ),
      clients: z.array(
        z.object({ client: z.string(), name: z.string(), handle: z.string().nullable(), color: z.string().nullable() }),
      ),
      listsByClient: z.record(
        z.string(),
        z.array(
          z.object({
            id: z.string(),
            client: z.string(),
            name: z.string(),
            label: z.string(),
            week: z.object({ from: z.string(), to: z.string() }).nullable(),
            cardCount: z.number(),
            isCurrentWeek: z.boolean(),
          }),
        ),
      ),
      existingCards: z.array(LinkedCard),
      attachableFiles: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          contentType: z.string().nullable(),
          kind: z.string(),
          preselected: z.boolean(),
        }),
      ),
    }),
    persisted: Persisted.nullable(),
  })
  .openapi("BlockPipelinePlan");

const busy = errorResponse(
  "Another step of this block is running (`pipeline.busy`), the request was used for another step (`pipeline.conflict`), or the step was done but the block could not record it (`pipeline.state_save_failed`)",
);

/** Smaller copies of long videos sent to the client, made the way the portal's own send makes them. */
const pipelineVideoCopies = createFfmpegVideoCopies();
const limited = errorResponse("Too many at once (`rate_limited`)");
const unavailable = errorResponse("The approval portal isn't available right now (`portal.unavailable`)");

/**
 * A content block's next step (docs/adr/doug-0152-jev-content-pipeline.md): the plan under the block (what Jev
 * suggests and the choices), a person's approval from one of its buttons, and the step a person confirmed, once.
 */
export function blockPipelineRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const pipeline = (): ContentPipelineDeps => {
    const a = deps.extras?.artifacts;
    if (!a) throw new Error("artifacts are not configured on this server");
    return {
      ...a,
      pubsub: deps.adapters.pubsub,
      // The whole portal: the engine narrows it to what the person may see (no finance but for administrators).
      portal: deps.adapters.approvalPortal ?? null,
      judge: deps.extras?.context?.judge,
      log: deps.log,
      videoCopies: pipelineVideoCopies,
    };
  };
  const tooFast = async (key: string, limit: number) =>
    !(await deps.adapters.rateLimiter.consume(key, { limit, windowMs: 10_000 })).allowed;
  /** The portal's own refusal as an answer, instead of a 500: its words when it said no, 502 when it didn't answer. */
  const refused = <C extends Context>(c: C, error: unknown) => {
    if (!(error instanceof ApprovalPortalError)) throw error;
    deps.log?.warn("approval portal call failed", { status: error.status, error: error.message });
    return error.status >= 400 && error.status < 500 && error.status !== 401
      ? apiError(c, 400, "portal.refused", error.message)
      : apiError(c, 502, "portal.unavailable", "The approval portal isn't available right now");
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/pipeline/plan",
      tags,
      security,
      summary:
        "A content block's next step: its stage, what Jev suggests and the choices (agents, clients, weeks, files)",
      description:
        "Read only. A block with no content to produce answers `applicable: false`. `refresh` decides again instead of reading the last decision.",
      request: {
        params: Params,
        body: body(
          z.object({
            version: z.number().int().min(1).optional(),
            refresh: z.boolean().optional(),
          }),
        ),
      },
      responses: { 200: json(Plan), ...errors, 429: limited, 502: unavailable },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      if (await tooFast(`block-pipeline-plan:${user.id}`, 60)) return apiError(c, 429, "rate_limited", "Slow down");
      try {
        return c.json(await orchestrateBlockNextStep(pipeline(), user.id, orgId, artifactId, c.req.valid("json")), 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/pipeline/approve",
      tags,
      security,
      summary: "Approve a content block's work from one of its buttons: the block then waits on its next step",
      description:
        "Kept in the block's state for everyone (`block.state`, `_pipeline`), which the agents read too: they leave the next step to the panel.",
      request: {
        params: Params,
        body: body(
          z.object({
            version: z.number().int().min(1),
            clientRequestId: RequestId,
            label: z.string().max(200).nullable().optional(),
            say: z.string().max(4000).nullable().optional(),
            buttonKey: z.string().max(120).nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ ok: z.literal(true), block: BlockState, plan: Plan })),
        ...errors,
        429: limited,
        502: unavailable,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      if (await tooFast(`block-pipeline-approve:${user.id}`, 30)) return apiError(c, 429, "rate_limited", "Slow down");
      try {
        return c.json(await approveBlockPipeline(pipeline(), user.id, orgId, artifactId, c.req.valid("json")), 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/pipeline/execute",
      tags,
      security,
      summary: "Do the next step a person confirmed for a content block, once per request",
      description:
        "A card in Gestão (with its producer), files on the card the work has, the client's approval, a hand-off in the conversation, or one card per chosen post. Gestão's steps need `assign_work`. The same `clientRequestId` answers what was done with `deduplicated: true`; another step still running is `409 pipeline.busy`.",
      request: {
        params: Params,
        body: body(
          z.object({
            version: z.number().int().min(1),
            clientRequestId: RequestId,
            action: Action,
            agentId: z.uuid().nullable().optional(),
            client: ClientId.nullable().optional(),
            listId: portalId("l").nullable().optional(),
            newListName: z.string().trim().min(1).max(80).nullable().optional(),
            newListWeek: z.object({ from: Day, to: Day }).nullable().optional(),
            cardId: portalId("c").nullable().optional(),
            title: z.string().max(120).nullable().optional(),
            caption: z.string().max(5000).nullable().optional(),
            produceOn: Day.nullable().optional(),
            postDate: z.string().max(40).nullable().optional(),
            note: z.string().max(2000).nullable().optional(),
            artifactIds: z.array(z.uuid()).max(20).optional(),
            sendToClient: z.boolean().optional(),
          }),
        ),
      },
      responses: {
        200: json(
          z.object({
            ok: z.literal(true),
            deduplicated: z.boolean(),
            execution: Execution,
            block: BlockState,
            plan: Plan,
          }),
        ),
        ...errors,
        409: busy,
        429: limited,
        502: unavailable,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      if (await tooFast(`block-pipeline-execute:${user.id}`, 20)) return apiError(c, 429, "rate_limited", "Slow down");
      const input = c.req.valid("json");
      // A send to the client's approval counts against the same per-person limit as the portal's own sends.
      if (
        (input.action === "send_to_client_portal" || input.sendToClient === true) &&
        !(await deps.adapters.rateLimiter.consume(`portal-send:${user.id}`, PORTAL_SENDS_PER_PERSON)).allowed
      ) {
        return apiError(c, 429, "rate_limited", "Too many sends for approval, wait a minute");
      }
      try {
        const done = await executeBlockPipeline(pipeline(), user.id, orgId, artifactId, input);
        deps.wakeWorkers?.();
        return c.json(done, 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  return app;
}
