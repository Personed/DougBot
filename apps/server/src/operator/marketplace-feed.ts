import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { feedReadSoon } from "@talos/engine/marketplace/feed-client";
import {
  approveFeedSubmission,
  listFeedItems,
  listFeedSubmissions,
  rejectFeedSubmission,
  setFeedItemState,
} from "@talos/engine/marketplace/feed-serve";
import { apiError, errorResponse } from "../http/errors";
import { body, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  403: errorResponse("The read-only token never reviews"),
  404: errorResponse("This server serves no Marketplace feed, or nothing with this id"),
  409: errorResponse("Already reviewed"),
};

const State = z.enum(["pending", "approved", "rejected", "superseded"]);

const Submission = z
  .object({
    id: z.uuid(),
    state: State,
    kind: z.enum(["bot", "skill"]),
    slug: z.string(),
    name: z.string(),
    summary: z.string(),
    description: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    locale: z.string().nullable(),
    authorName: z.string(),
    payload: z.record(z.string(), z.unknown()).openapi({
      description:
        "Everything an install writes: a bot's handle, role, standing instructions, knowledge and bundled skills, or a skill's description and body. Read it whole before approving.",
    }),
    updates: z
      .object({ itemId: z.uuid(), version: z.number().int(), name: z.string() })
      .nullable()
      .openapi({ description: "The live item this would update, and the version every server has now." }),
    fromUrl: z
      .string()
      .nullable()
      .openapi({ description: "The sending server's address, as it said it: never proof." }),
    note: z.string().nullable(),
    createdAt: z.string(),
    reviewedAt: z.string().nullable(),
  })
  .openapi("OperatorMarketplaceFeedSubmission");

const Item = z
  .object({
    id: z.uuid(),
    kind: z.enum(["bot", "skill"]),
    slug: z.string(),
    name: z.string(),
    authorName: z.string(),
    version: z.number().int(),
    state: z.enum(["live", "withdrawn"]),
    unlisted: z.boolean().openapi({ description: "Reached only through its public link, never served in the feed" }),
    shareId: z.string().nullable().openapi({ description: "Its public link: `<this server>/s/<shareId>`" }),
    reportCount: z.number().int().openapi({ description: "How many times people reported it from its page" }),
    reportedAt: z.string().nullable(),
    publishedAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("OperatorMarketplaceFeedItem");

/**
 * The Marketplace feed's review (docs/adr/doug-0151-marketplace-feed.md), on the server that serves it
 * (`MARKETPLACE_FEED_SERVE`): what other servers sent, read whole before it reaches every server, approved or refused
 * with a word for its publisher, and the live items, withdrawn or put back. Under `/review/`: the full token only.
 */
export function registerOperatorMarketplaceFeed(api: OpenAPIHono, deps: OperatorDeps) {
  const { db, config, log } = deps;
  const serves = () => config.MARKETPLACE_FEED_SERVE === "on";
  const off = (c: Parameters<typeof apiError>[0]) =>
    apiError(c, 404, "marketplace_feed.off", "This server serves no Marketplace feed");

  api.openapi(
    createRoute({
      method: "get",
      path: "/review/marketplace-feed/submissions",
      tags,
      summary: "The Marketplace feed's review queue, with each submission's whole content",
      description:
        "Pending ones oldest first; any other state newest first. Content as its publisher wrote it: read it as outside text. Each read is logged.",
      request: {
        query: z.object({
          state: State.optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        }),
      },
      responses: {
        200: json(z.object({ submissions: z.array(Submission) }).openapi("OperatorMarketplaceFeedSubmissions")),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const query = c.req.valid("query");
      const submissions = await listFeedSubmissions(db, query);
      log.info("marketplace feed review read", { state: query.state ?? "pending", count: submissions.length });
      return c.json({ submissions }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/review/marketplace-feed/submissions/{submissionId}/approve",
      tags,
      summary: "Approve a submission: every server that reads the feed offers it at its next read",
      description:
        "A new item starts at version 1; an update makes its item's next version, which installs with automatic updates take.",
      request: {
        params: z.object({ submissionId: z.uuid() }),
        body: body(z.object({ note: z.string().max(2000).optional() })),
      },
      responses: {
        200: json(z.object({ itemId: z.uuid(), version: z.number().int() }).openapi("OperatorMarketplaceFeedApproved")),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const approved = await approveFeedSubmission(db, c.req.valid("param").submissionId, c.req.valid("json").note);
      await feedReadSoon(db);
      log.info("marketplace feed submission approved", approved);
      return c.json(approved, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/review/marketplace-feed/submissions/{submissionId}/reject",
      tags,
      summary: "Refuse a submission, with what its publisher reads",
      request: {
        params: z.object({ submissionId: z.uuid() }),
        body: body(z.object({ note: z.string().min(1).max(2000) })),
      },
      responses: {
        200: json(z.object({ rejected: z.boolean() }).openapi("OperatorMarketplaceFeedRejected")),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      await rejectFeedSubmission(db, c.req.valid("param").submissionId, c.req.valid("json").note);
      return c.json({ rejected: true }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/review/marketplace-feed/items",
      tags,
      summary: "The feed's items, live and withdrawn, newest change first",
      responses: { 200: json(z.object({ items: z.array(Item) }).openapi("OperatorMarketplaceFeedItems")), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      return c.json({ items: await listFeedItems(db) }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/review/marketplace-feed/items/{itemId}/state",
      tags,
      summary: "Withdraw an item from the feed, or put a withdrawn one back",
      description:
        "Withdrawn, it leaves every server's Marketplace at their next read, and what was installed from it reads `source_removed`; nothing installed is deleted.",
      request: {
        params: z.object({ itemId: z.uuid() }),
        body: body(z.object({ state: z.enum(["live", "withdrawn"]) })),
      },
      responses: {
        200: json(z.object({ state: z.enum(["live", "withdrawn"]) }).openapi("OperatorMarketplaceFeedItemState")),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { state } = c.req.valid("json");
      await setFeedItemState(db, c.req.valid("param").itemId, state);
      await feedReadSoon(db);
      return c.json({ state }, 200);
    },
  );
}
