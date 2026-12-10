import {
  bugInviteUrl,
  bugReportDesk,
  createBugInvites,
  listBugInvites,
  listDeskPulls,
  revokeBugInvite,
} from "@dougbot/engine/bug-reports";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../http/errors";
import { body, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  404: errorResponse("This server takes no bug reports, or no invitation with this id"),
};

const Invite = z
  .object({
    id: z.uuid(),
    label: z.string().nullable().openapi({ description: "Whom it was made for, in the operator's words." }),
    state: z.enum(["pending", "accepted", "producing", "revoked"]).openapi({
      description:
        "`pending`: made, not opened. `accepted`: a person came in, no pull request yet. `producing`: the agent opened at least one for them. `revoked`.",
    }),
    createdAt: z.string(),
    usedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    lastSeenAt: z.string().nullable().openapi({ description: "When that person last opened `/reportabug`." }),
    person: z.object({ id: z.string(), name: z.string(), email: z.string() }).nullable(),
    pulls: z.object({
      opened: z.number().int(),
      merged: z.number().int(),
      deployed: z.number().int().openapi({ description: "Merged, and in what this server runs." }),
      lastAt: z.string().nullable(),
    }),
  })
  .openapi("OperatorBugInvite");

/**
 * `/reportabug`'s invitations for partner developers (docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"):
 * the operator's panel makes them, one link per person, lists who came in and what they got fixed, and revokes them.
 */
export function registerOperatorBugInvites(api: OpenAPIHono, deps: OperatorDeps) {
  const { db, config } = deps;
  const desk = () => bugReportDesk(config);
  const noDesk = (c: Parameters<typeof apiError>[0]) =>
    apiError(c, 404, "bug_report.no_desk", "This server takes no bug reports");

  api.openapi(
    createRoute({
      method: "get",
      path: "/bug-invites",
      tags,
      summary: "Partner developers' invitations to report bugs, newest first",
      description:
        "Each with its state, who came in through it, when they last opened the page and their pull requests (opened, merged, in production), read from GitHub.",
      responses: { 200: json(z.object({ invites: z.array(Invite) }).openapi("OperatorBugInvites")), ...errors },
    }),
    async (c) => {
      const found = desk();
      if (!found) return noDesk(c);
      return c.json({ invites: await listBugInvites({ db }, found, config.DOUG_COMMIT || null) }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/bug-pulls",
      tags,
      summary: "Every pull request the bug reports' agent opened, newest first",
      description:
        "Read from each person's conversation with the agent (docs/adr/doug-0064-report-a-bug.md, addendum \"the owner's pull requests\"): the number, its state on GitHub, whether this server runs its merge, and whom it was for. No title: read it from GitHub.",
      responses: {
        200: json(
          z
            .object({
              commit: z.string().nullable().openapi({ description: "The commit this server runs." }),
              pulls: z.array(
                z.object({
                  number: z.number().int(),
                  url: z.string(),
                  state: z.enum(["open", "closed", "merged", "unknown"]),
                  mergedAt: z.string().nullable(),
                  deployed: z.boolean().nullable(),
                  linkedAt: z.string(),
                  person: z.object({ id: z.string(), name: z.string(), email: z.string() }),
                }),
              ),
            })
            .openapi("OperatorBugPulls"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const found = desk();
      if (!found) return noDesk(c);
      const commit = config.DOUG_COMMIT || null;
      return c.json({ commit, pulls: await listDeskPulls({ db }, found, commit) }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/bug-invites",
      tags,
      summary: "Make invitations to report bugs",
      description:
        "One link per label, each working once, for one person, who signs in (Google included) and joins for good. The links come back only here: only their hashes are kept.",
      request: {
        body: body(z.object({ labels: z.array(z.string().max(120).nullable()).min(1).max(20) })),
      },
      responses: {
        200: json(
          z
            .object({ invites: z.array(z.object({ id: z.uuid(), label: z.string().nullable(), url: z.string() })) })
            .openapi("OperatorBugInvitesMade"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const found = desk();
      if (!found) return noDesk(c);
      const labels = c.req.valid("json").labels.map((l) => l?.trim() || null);
      const made = await createBugInvites(db, found, labels);
      return c.json(
        { invites: made.map((m) => ({ id: m.id, label: m.label, url: bugInviteUrl(config.PUBLIC_URL, m.token) })) },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/bug-invites/{inviteId}/revoke",
      tags,
      summary: "Revoke an invitation to report bugs",
      description:
        "Its link stops working and whoever came in through it leaves the bug reports' workspace (`removed`); their conversation stays. Revoking again answers the same.",
      request: { params: z.object({ inviteId: z.uuid() }) },
      responses: {
        200: json(z.object({ revoked: z.boolean(), removed: z.boolean() }).openapi("OperatorBugInviteRevoke")),
        ...errors,
      },
    }),
    async (c) => {
      const found = desk();
      if (!found) return noDesk(c);
      const result = await revokeBugInvite({ db, pubsub: deps.pubsub }, found, c.req.valid("param").inviteId);
      if (!result) return apiError(c, 404, "not_found", "No invitation with this id");
      return c.json(result, 200);
    },
  );
}
