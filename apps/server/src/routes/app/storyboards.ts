import { createRoute, z } from "@hono/zod-openapi";
import {
  changeStoryboard,
  latestStoryboard,
  requestStoryboard,
  reviewStoryboard,
} from "@talos/engine/storyboard-previews";
import { errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const path = "/organizations/{orgId}/blocks/{artifactId}/storyboard";
const params = OrgParams.extend({ artifactId: z.uuid() });
const select = z.object({ part: z.string().min(1).max(128) });
const version = z.number().int().min(1);
const query = select.extend({ version: z.coerce.number().int().min(1) });
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const format = z.enum(["mp4", "gif"]);
const job = z.object({
  id: z.uuid(),
  status: z.enum(["queued", "running", "succeeded", "failed", "canceled"]),
  format,
  artifactId: z.uuid().nullable(),
  error: z.string().nullable(),
});
const composition = z.object({
  template: z.object({ id: z.literal("portrait-captions"), version: z.literal(1) }),
  seconds: z.number(),
  scenes: z.array(
    z.object({
      position: z.number(),
      seconds: z.number(),
      title: z.string(),
      caption: z.string(),
      transition: z.literal("cut"),
      asset: z.null(),
    }),
  ),
});
const tags = ["Drive"];

export function storyboardRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const artifacts = () => {
    if (!deps.extras?.artifacts) throw new Error("artifacts are not configured on this server");
    return deps.extras.artifacts;
  };
  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "Read a person's latest storyboard preview",
      request: { params, query },
      responses: {
        200: json(z.object({ available: z.boolean(), stale: z.boolean(), blocked: z.boolean(), job: job.nullable() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(
        await latestStoryboard(artifacts(), c.get("user").id, orgId, artifactId, c.req.valid("query")),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: `${path}/review`,
      tags,
      security,
      summary: "Review the exact composition before requesting a preview",
      request: { params, query },
      responses: { 200: json(z.object({ rev: z.number(), digest, composition })), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { rev, digest, composition } = await reviewStoryboard(
        artifacts(),
        c.get("user").id,
        orgId,
        artifactId,
        c.req.valid("query"),
      );
      return c.json({ rev, digest, composition }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path,
      tags,
      security,
      summary: "Queue the confirmed storyboard revision",
      request: {
        params,
        body: body(
          select.extend({
            version,
            format,
            digest,
            rev: z.number().int().min(0),
            clientRequestId: z.uuid(),
          }),
        ),
      },
      responses: { 202: json(job), ...errors, 429: errorResponse("Storyboard queue full") },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(
        await requestStoryboard(artifacts(), c.get("user").id, orgId, artifactId, c.req.valid("json")),
        202,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: `${path}/{jobId}`,
      tags,
      security,
      summary: "Cancel a storyboard preview or retry a failed publication",
      request: {
        params: params.extend({ jobId: z.uuid() }),
        body: body(z.object({ action: z.enum(["cancel", "retry"]) })),
      },
      responses: { 200: json(job), ...errors, 429: errorResponse("Storyboard queue full") },
    }),
    async (c) => {
      const { orgId, artifactId, jobId } = c.req.valid("param");
      const { action } = c.req.valid("json");
      return c.json(await changeStoryboard(artifacts(), c.get("user").id, orgId, artifactId, jobId, action), 200);
    },
  );
  return app;
}
