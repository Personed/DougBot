import {
  androidApkUpdatedAt,
  bugDeskNow,
  bugReportDesk,
  bugReportDeskView,
  bugReportPulls,
  claimBugInvite,
  enterBugDesk,
  openBugReport,
  touchBugReporter,
} from "@dougbot/engine/bug-reports";
import { ForbiddenError, NotFoundError, TooManyError } from "@dougbot/engine/errors";
import { getMembership } from "@dougbot/engine/organizations";
import { voiceOn } from "@dougbot/engine/voice";
import { createRoute, z } from "@hono/zod-openapi";
import { errorResponse } from "../../http/errors";
import { type AppDeps, createAppRouter, errors, json, requireSession, security } from "./context";

const tags = ["Bug reports"];

/** Reports a person opens in an hour: more than anyone writes by hand, too few to flood the agent. */
const OPENS_PER_HOUR = { limit: 20, windowMs: 60 * 60_000 };

const BugReportDesk = z
  .object({
    agent: z.object({ id: z.uuid(), name: z.string(), handle: z.string() }),
    workspace: z.object({ id: z.uuid(), name: z.string() }),
    member: z.boolean().openapi({ description: "Whether the person is already in the workspace." }),
    channelId: z.uuid().nullable().openapi({
      description: "My DM with the agent, where my reports went: the page shows it. Null before the first.",
    }),
    voice: z.boolean().openapi({
      description:
        "Whether a recording of the person's voice can go with the report: this server makes out speech and the workspace takes voice messages (ADR 0100).",
    }),
  })
  .openapi("BugReportDesk");

const OpenedBugReport = z
  .object({
    orgId: z.uuid(),
    agentId: z.uuid(),
    channelId: z.uuid().openapi({ description: "The person's DM with the agent: the files and the report go there." }),
  })
  .openapi("OpenedBugReport");

const ReportPull = z
  .object({
    number: z.number().int(),
    url: z.string(),
    title: z.string().nullable(),
    state: z.enum(["open", "closed", "merged", "unknown"]).openapi({
      description: "From GitHub; `unknown` when GitHub didn't answer.",
    }),
    mergedAt: z.string().nullable(),
    deployed: z.boolean().nullable().openapi({
      description:
        "Whether the commit this server runs holds the pull request's merge. Null when it can't say: not merged, or the server doesn't know its commit.",
    }),
    linkedAt: z.string().openapi({ description: "When the agent first linked it in my conversation." }),
  })
  .openapi("ReportPull");

const BugDeskPeer = z
  .object({
    id: z.string(),
    name: z.string().openapi({ description: "Their first name." }),
    title: z.string().nullable().openapi({
      description: "What they work on: their current session's title. Null while they haven't written in it.",
    }),
    working: z.boolean().openapi({ description: "Whether the agent is at work on their report now." }),
    seenAt: z.string(),
  })
  .openapi("BugDeskPeer");

const ReportPulls = z
  .object({
    pulls: z.array(ReportPull),
    commit: z.string().nullable().openapi({ description: "The commit this server runs (`DOUG_COMMIT`), if known." }),
    version: z.string().nullable().openapi({ description: "This server's version (`APP_VERSION`)." }),
    androidUpdatedAt: z.string().nullable().openapi({
      description: "When the Android APK was last published; null when it can't be read.",
    }),
  })
  .openapi("ReportPulls");

/**
 * `/reportabug` (docs/adr/doug-0064-report-a-bug.md): the workspace and the agent this server set aside for bug
 * reports (`BUG_REPORTS_ORG_ID`, `BUG_REPORTS_AGENT_ID`). Any signed-in person reads who answers and opens a report,
 * which makes them a member there and opens their DM with the agent. 404 where the server keeps no desk.
 */
export function bugReportRoutes(deps: AppDeps) {
  const { db, config, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/bug-reports", requireSession(deps.auth));
  app.use("/bug-reports/*", requireSession(deps.auth));
  const desk = () => {
    const found = bugReportDesk(config);
    if (!found) throw new NotFoundError("This server takes no bug reports");
    return found;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/bug-reports",
      tags,
      summary: "Who takes bug reports here",
      description:
        "The agent and the workspace behind `/reportabug`, whether I am already in it, and whether a voice recording can go with a report. 404 where the server takes none.",
      security,
      responses: { 200: json(BugReportDesk), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const found = desk();
      const userId = c.get("user").id;
      const view = await bugReportDeskView(db, found, userId);
      if (!view) throw new NotFoundError("This server takes no bug reports");
      if (view.member) await touchBugReporter(db, found, userId);
      const speech = deps.extras?.voice;
      return c.json({ ...view, voice: speech ? await voiceOn(speech, found.orgId) : false }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/bug-reports",
      tags,
      summary: "Open a bug report",
      description:
        "Opens my DM with the bug reports' agent; whoever isn't a member yet comes in (`enterBugDesk`); 403 `bug_report.invite_only` once revoked. The page then uploads the pictures and the recording to that DM (`channelId`) and posts the report there, which starts the agent. 429 past twenty an hour.",
      security,
      responses: {
        200: json(OpenedBugReport),
        401: errors[401],
        403: errors[403],
        404: errors[404],
        409: errors[409],
        429: errorResponse("Too many reports for now (`rate_limited`)"),
      },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const found = desk();
      if (!(await adapters.rateLimiter.consume(`bug-report:${userId}`, OPENS_PER_HOUR)).allowed)
        throw new TooManyError("Too many reports for now");
      return c.json(await openBugReport({ db, pubsub: adapters.pubsub }, found, userId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/bug-reports/invites/claim",
      tags,
      summary: "Come in through an invitation",
      description:
        'Spends a `/reportabug` invitation (`?convite=`) on me: I join the bug reports\' workspace as a member, for good (docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"). Already in: `member`, and the link stays unspent. 404 `bug_report.invite_invalid` (unknown or revoked), 409 `bug_report.invite_used`, 429 past twenty tries an hour.',
      security,
      request: {
        body: { content: { "application/json": { schema: z.object({ token: z.string().min(8).max(200) }) } } },
      },
      responses: {
        200: json(z.object({ outcome: z.enum(["joined", "member"]) }).openapi("BugInviteClaim")),
        401: errors[401],
        404: errors[404],
        409: errors[409],
        429: errorResponse("Too many tries for now (`rate_limited`)"),
      },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const found = desk();
      if (!(await adapters.rateLimiter.consume(`bug-invite:${userId}`, OPENS_PER_HOUR)).allowed)
        throw new TooManyError("Too many tries for now");
      const { token } = c.req.valid("json");
      return c.json({ outcome: await claimBugInvite(db, found, userId, token) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/bug-reports/enter",
      tags,
      summary: "Come in, no invitation needed",
      description:
        "Makes me a member of the bug reports' workspace (docs/adr/doug-0064-report-a-bug.md, addendum \"open to anyone\"), listed in the operator's panel as a partner. Already in: `member`. 403 `bug_report.invite_only` once the operator revoked me.",
      security,
      responses: {
        200: json(z.object({ outcome: z.enum(["joined", "member"]) }).openapi("BugDeskEnter")),
        401: errors[401],
        403: errors[403],
        404: errors[404],
      },
    }),
    async (c) => c.json({ outcome: await enterBugDesk(db, desk(), c.get("user").id) }, 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/bug-reports/pulls",
      tags,
      summary: "My bug reports' pull requests",
      description:
        'Every pull request the agent linked in my conversation, newest first, with its state on GitHub and whether it already runs on this server (docs/adr/doug-0064-report-a-bug.md, addendum "my pull requests").',
      security,
      responses: { 200: json(ReportPulls), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const commit = config.DOUG_COMMIT || null;
      const [pulls, androidUpdatedAt] = await Promise.all([
        bugReportPulls({ db }, desk(), c.get("user").id, commit),
        androidApkUpdatedAt(),
      ]);
      return c.json({ pulls, commit, version: config.APP_VERSION || null, androidUpdatedAt }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/bug-reports/now",
      tags,
      summary: "Who else is on the page now",
      description:
        'The other partner developers with the page open in the last minutes, each with their first name and their current session\'s title (docs/adr/doug-0064-report-a-bug.md, addendum "who else is on"). Asking keeps me on the list too. Members only.',
      security,
      responses: {
        200: json(z.object({ peers: z.array(BugDeskPeer) })),
        401: errors[401],
        403: errors[403],
        404: errors[404],
      },
    }),
    async (c) => {
      const found = desk();
      const userId = c.get("user").id;
      if (!(await getMembership(db, userId, found.orgId))) {
        throw new ForbiddenError("Bug reports here are by invitation", "bug_report.invite_only");
      }
      await touchBugReporter(db, found, userId);
      return c.json({ peers: await bugDeskNow(db, found, userId) }, 200);
    },
  );

  return app;
}
