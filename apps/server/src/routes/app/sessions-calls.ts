import { createRoute, z } from "@hono/zod-openapi";
import { compactConversationNow, getConversationContextStatus } from "@talos/engine/conversation-commands";
import {
  listSessions,
  renameSession,
  reopenSession,
  SESSION_TITLE_MAX,
  sessionMessages,
  startSession,
} from "@talos/engine/conversation-sessions";
import { NotFoundError } from "@talos/engine/errors";
import {
  CALL_ABOUT_MAX,
  CALL_TARGETS,
  endPhoneCall,
  myPhoneNumber,
  myPhoneProfile,
  type PhoneDeps,
  phoneCallReadiness,
  phoneCallRecording,
  phoneCallView,
  requestPhoneCall,
  saveMyPhoneNumber,
  setUseMyCallerId,
  startPhoneCallerIdVerification,
  takeOverPhoneCall,
} from "@talos/engine/phone-calls";
import { rangedResponse } from "../../http/byte-range";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";
import { Message } from "./schemas";

const ChannelParams = OrgParams.extend({ channelId: z.uuid() });
/** `first`: the conversation's first session, before any "Nova sessão". */
const SessionParams = ChannelParams.extend({
  sessionId: z.union([z.uuid(), z.literal("first")]).openapi({ description: "A session's id, or `first`." }),
});
const sessionIdOf = (id: string) => (id === "first" ? null : id);

const Span = z.object({ from: z.string(), until: z.string() });
export const ConversationSession = z
  .object({
    id: z.uuid().nullable().openapi({ description: "Null: the conversation's first session, before any boundary." }),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    current: z.boolean(),
    title: z.string().nullable().openapi({ description: "The first thing a person said in it." }),
    name: z.string().nullable().openapi({ description: "The name a person gave its tab, shown before the title." }),
    messages: z.number().int(),
    spans: z.array(Span).openapi({ description: "What a reopened session carries from the one it reopened." }),
    heldRunIds: z.array(z.string()).openapi({
      description: "Runs at work when it started: they and their messages stay in the session before.",
    }),
    continuesId: z.uuid().nullable(),
    startedBy: z
      .object({ id: z.string(), name: z.string() })
      .nullable()
      .openapi({ description: "Who started it with the pencil; null for the first session." }),
    summary: z
      .object({
        status: z.enum(["pending", "done", "empty", "failed"]),
        title: z.string().nullable(),
        text: z.string().nullable(),
        decisions: z.array(z.string()),
        openItems: z.array(z.string()),
        files: z.array(z.string()),
      })
      .nullable()
      .openapi({
        description:
          "A closed session's compaction (`pending` while it is written or retried; `empty`: nothing was said). Null for the current one.",
      }),
  })
  .openapi("ConversationSession");

const Readiness = z
  .object({
    state: z.enum(["ready", "no_line", "not_allowed"]),
    canSetUp: z.boolean(),
    source: z.enum(["none", "house", "owner"]),
    fromNumber: z.string(),
    myNumber: z.string().nullable(),
    myNumberVerified: z.boolean(),
    useMyNumber: z.boolean(),
    canVerifyNumber: z.boolean(),
    canTakeOver: z.boolean(),
    canEndCall: z.boolean(),
  })
  .openapi("PhoneCallReadiness");

export const PhoneCall = z
  .object({
    id: z.uuid(),
    to: z.string(),
    fromNumber: z.string().nullable(),
    name: z.string().nullable(),
    status: z.enum(["calling", "live", "taken_over", "wrapping_up", "ended", "failed"]),
    seconds: z.number().int().nullable(),
    lines: z.array(
      z.object({
        who: z.enum(["agent", "person", "owner"]),
        text: z.string(),
        at: z.string().optional(),
      }),
    ),
    createdAt: z.string(),
    answeredAt: z.string().nullable(),
    takenOverBy: z.string().nullable(),
    takenOverAt: z.string().nullable(),
    hasRecording: z.boolean(),
    canEnd: z.boolean(),
    canTakeOver: z.boolean(),
    endedAt: z.string().nullable(),
  })
  .openapi("PhoneCall");

const CallerIdProfile = z
  .object({
    number: z.string().nullable(),
    verified: z.boolean(),
    useAsCallerId: z.boolean(),
    pending: z
      .object({
        number: z.string(),
        code: z.string(),
        expiresAt: z.string(),
      })
      .nullable(),
  })
  .openapi("PhoneCallerIdProfile");

const TakeOverResult = z
  .discriminatedUnion("transport", [
    z.object({
      transport: z.literal("relay"),
      ticket: z.string(),
      path: z.string(),
      sampleRate: z.number().int(),
      call: PhoneCall,
    }),
    z.object({
      transport: z.literal("phone"),
      to: z.string(),
      call: PhoneCall,
    }),
  ])
  .openapi("PhoneTakeOverResult");

const ContextSummary = z.object({
  id: z.uuid(),
  content: z.string(),
  coversUntil: z.string().nullable(),
  updatedAt: z.string(),
});

export const ConversationContextStatus = z
  .object({
    channelId: z.uuid(),
    channelKind: z.string(),
    threadId: z.uuid().nullable(),
    agent: z
      .object({
        id: z.uuid(),
        name: z.string(),
        handle: z.string(),
        brain: z.string(),
        model: z.string().nullable(),
        autoCompact: z.boolean(),
        contextTokens: z.number().int().nullable(),
      })
      .nullable(),
    session: z
      .object({
        id: z.uuid(),
        provider: z.string(),
        compactionMode: z.enum(["native", "events", "handoff", "unsupported"]),
        usedTokens: z.number().int().nullable(),
        windowTokens: z.number().int().nullable(),
        effectiveWindowTokens: z.number().int().nullable(),
        percent: z.number().int().nullable(),
        compactionPending: z.boolean(),
        compactionStoppedReason: z.enum(["ineffective", "failed"]).nullable(),
        compactionInstructions: z.string().nullable(),
        updatedAt: z.string(),
      })
      .nullable(),
    conversation: z.object({
      messageCount: z.number().int(),
      summary: ContextSummary.nullable(),
    }),
  })
  .openapi("ConversationContextStatus");

export const CompactConversationResult = z
  .object({
    mode: z.enum(["scheduled", "summarized", "nothing_to_compact", "unavailable"]),
    sessionId: z.uuid().nullable(),
    provider: z.string().nullable(),
    agentId: z.uuid().nullable(),
    instructions: z.string().nullable(),
    messageCount: z.number().int().nullable(),
    summaryId: z.uuid().nullable(),
    summaryPreview: z.string().nullable(),
  })
  .openapi("CompactConversationResult");

const tags = ["Conversations"];
const SESSION_WRITES = { limit: 30, windowMs: 60_000 };
const CALLS = { limit: 6, windowMs: 60_000 };
const CALL_CONTROLS = { limit: 20, windowMs: 60_000 };
const VERIFY_CALLER_ID = { limit: 5, windowMs: 60_000 };

/**
 * "Nova sessão" (docs/adr/doug-0056-conversation-sessions.md) and a person asking their Doug for a phone call
 * (docs/adr/doug-0055-redesign-vidro.md), for the web and the phone app alike.
 */
export function sessionsAndCallsRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.use("/account/*", requireSession(deps.auth));
  const allowed = async (key: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(key, limit)).allowed;
  const tooMany = { 429: errorResponse("Too many tries (`rate_limited`)") };
  const phone = (): PhoneDeps => {
    const d = deps.extras?.phone;
    if (!d) throw new NotFoundError();
    return d;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/sessions",
      tags,
      security,
      summary: "A conversation's sessions: the current one first, then the earlier ones",
      description:
        "Empty while nobody ever started a new session there: the whole conversation is one. Each has its title (the first thing a person said in it) and when it started and ended; `heldRunIds` are runs that were at work when it started and stay in the session before (docs/adr/doug-0056-conversation-sessions.md).",
      request: { params: ChannelParams },
      responses: { 200: json(z.object({ sessions: z.array(ConversationSession) })), ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json({ sessions: await listSessions(db, c.get("user").id, orgId, channelId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/sessions",
      tags,
      security,
      summary: "Start a new session (the pencil)",
      description:
        "The agents here start fresh from now, for everyone in the conversation: their runs read only what comes after it (their memory, skills, the workspace's context and the earlier sessions' summaries stay), and a computer brain starts a new session. Runs at work keep going in the session before. The session it closes is compacted into a summary and memory by a job. Who may write here starts one, an administrator always (403 `session.not_allowed`). Earlier sessions stay listed.",
      request: { params: ChannelParams },
      responses: { 200: json(z.object({ session: ConversationSession.nullable() })), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed(`sessions:${user.id}`, SESSION_WRITES)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const session = await startSession(db, user.id, orgId, channelId, { pubsub: deps.adapters.pubsub });
      return c.json({ session }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/sessions/{sessionId}/messages",
      tags,
      security,
      summary: "The messages of one session, oldest first",
      request: { params: SessionParams },
      responses: { 200: json(z.object({ messages: z.array(Message) })), ...errors },
    }),
    async (c) => {
      const { orgId, channelId, sessionId } = c.req.valid("param");
      const messages = await sessionMessages(db, c.get("user").id, orgId, channelId, sessionIdOf(sessionId));
      return c.json({ messages }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/sessions/{sessionId}/reopen",
      tags,
      security,
      summary: "Reopen an earlier session to go on with it",
      description:
        "A new session now that carries the earlier one: the agents read it again and the conversation shows it. The session that was current stays listed (404 for the current one or an unknown id).",
      request: { params: SessionParams },
      responses: { 200: json(z.object({ session: ConversationSession.nullable() })), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId, sessionId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed(`sessions:${user.id}`, SESSION_WRITES)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const session = await reopenSession(db, user.id, orgId, channelId, sessionIdOf(sessionId), {
        pubsub: deps.adapters.pubsub,
      });
      return c.json({ session }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/channels/{channelId}/sessions/{sessionId}/title",
      tags,
      security,
      summary: "Name a session's tab",
      description:
        "The name goes to the tab the session belongs to (its chain of reopenings), for everyone in the conversation; blank gives the tab back its first line (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-11). 404 for an unknown session, 403 `session.not_allowed` for who may not start a session here.",
      request: {
        params: SessionParams,
        body: body(z.object({ title: z.string().max(SESSION_TITLE_MAX * 4) })),
      },
      responses: { 200: json(z.object({ session: ConversationSession.nullable() })), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId, sessionId } = c.req.valid("param");
      const { title } = c.req.valid("json");
      const user = c.get("user");
      if (!(await allowed(`sessions:${user.id}`, SESSION_WRITES)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const session = await renameSession(db, user.id, orgId, channelId, sessionIdOf(sessionId), title, {
        pubsub: deps.adapters.pubsub,
      });
      return c.json({ session }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/channels/{channelId}/sessions/current",
      tags,
      security,
      summary: "Go back to an earlier session (the phone app's way to reopen one)",
      description:
        "The same as `POST …/sessions/{sessionId}/reopen`: `id` is the session's id, null or `first` for the conversation's first.",
      request: {
        params: ChannelParams,
        body: body(z.object({ id: z.union([z.uuid(), z.literal("first")]).nullable() })),
      },
      responses: { 200: json(z.object({ session: ConversationSession.nullable() })), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const { id } = c.req.valid("json");
      const user = c.get("user");
      if (!(await allowed(`sessions:${user.id}`, SESSION_WRITES)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const session = await reopenSession(db, user.id, orgId, channelId, id === null ? null : sessionIdOf(id), {
        pubsub: deps.adapters.pubsub,
      });
      return c.json({ session }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/context-status",
      tags,
      security,
      summary: "Live context usage, auto-compaction settings and summary state for `/context`",
      request: {
        params: ChannelParams,
        query: z.object({
          threadId: z.uuid().optional(),
          agentId: z.uuid().optional(),
        }),
      },
      responses: { 200: json(ConversationContextStatus), ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const { threadId, agentId } = c.req.valid("query");
      const status = await getConversationContextStatus(db, c.get("user").id, orgId, channelId, {
        threadId: threadId ?? null,
        agentId: agentId ?? null,
        machines: deps.extras?.sandbox?.machines?.hub ?? null,
      });
      return c.json(status, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/compact",
      tags,
      security,
      summary: "Manually compact context (`/compact [instructions]`) without clearing visible messages",
      request: {
        params: ChannelParams,
        body: {
          required: false,
          content: {
            "application/json": {
              schema: z.object({
                threadId: z.uuid().nullable().optional(),
                agentId: z.uuid().nullable().optional(),
                instructions: z.string().trim().max(500).nullable().optional(),
              }),
            },
          },
        },
      },
      responses: { 200: json(CompactConversationResult), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed(`compact:${user.id}`, SESSION_WRITES))) {
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      }
      const input = c.req.valid("json") ?? {};
      const result = await compactConversationNow(
        { db, context: deps.extras?.context ?? null },
        user.id,
        orgId,
        channelId,
        {
          threadId: input.threadId ?? null,
          agentId: input.agentId ?? null,
          instructions: input.instructions ?? null,
        },
      );
      return c.json(result, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/phone-calls/ready",
      tags: ["Phone calls"],
      security,
      summary: "Whether the Doug here can call for you, and your own number",
      description:
        "`ready`: it can call now; `no_line`: no owner connected a phone line (`canSetUp`: you can, Settings › Voz); `not_allowed`: only owners and administrators ask for calls.",
      request: { params: OrgParams },
      responses: { 200: json(Readiness), ...errors },
    }),
    async (c) => c.json(await phoneCallReadiness(phone(), c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/phone-calls",
      tags: ["Phone calls"],
      security,
      summary: "Ask the Doug to call: you (`me`) or someone else (`other`)",
      description:
        "`me` calls your own number: `to` once (kept on your account), then nothing (400 `phone.number_needed` while none is kept). `other` needs `to` and `about`. The workspace's phone rules apply: owners and administrators only (403 `phone.not_allowed`), an owner's line (400 `phone.no_line`), the voice and its credits (`phone.engine`, `phone.no_wallet`, `phone.no_credits`); `phone.failed` when the calling service refused. The call shows in `channelId` (default: your DM with the Doug) as a card, and what was said comes back to the Doug there.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            target: z.enum(CALL_TARGETS),
            to: z.string().trim().max(40).nullable().optional(),
            name: z.string().trim().max(120).nullable().optional(),
            about: z.string().trim().max(CALL_ABOUT_MAX).nullable().optional(),
            channelId: z.uuid().nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ call: PhoneCall, channelId: z.uuid(), messageId: z.uuid() })),
        ...errors,
        ...tooMany,
      },
    }),
    async (c) => {
      const user = c.get("user");
      if (!(await allowed(`phone-calls:${user.id}`, CALLS)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      return c.json(await requestPhoneCall(phone(), user.id, c.req.valid("param").orgId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/phone-calls/{callId}",
      tags: ["Phone calls"],
      security,
      summary: "One call: how it is going and, once it ended, what was said",
      request: { params: OrgParams.extend({ callId: z.uuid() }) },
      responses: { 200: json(PhoneCall), ...errors },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      return c.json(await phoneCallView(phone(), c.get("user").id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/phone-calls/{callId}/end",
      tags: ["Phone calls"],
      security,
      summary: "Hang up an active phone call",
      request: { params: OrgParams.extend({ callId: z.uuid() }) },
      responses: { 200: json(PhoneCall), ...errors, ...tooMany },
    }),
    async (c) => {
      const user = c.get("user");
      if (!(await allowed(`phone-call-ctrl:${user.id}`, CALL_CONTROLS)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const { orgId, callId } = c.req.valid("param");
      return c.json(await endPhoneCall(phone(), user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/phone-calls/{callId}/takeover",
      tags: ["Phone calls"],
      security,
      summary: "Take over an active phone call in-app or on your own phone",
      request: {
        params: OrgParams.extend({ callId: z.uuid() }),
        body: {
          required: false,
          content: {
            "application/json": {
              schema: z.object({
                mode: z.enum(["relay", "phone"]).optional(),
                sampleRate: z.number().int().min(8000).max(48000).optional(),
              }),
            },
          },
        },
      },
      responses: { 200: json(TakeOverResult), ...errors, ...tooMany },
    }),
    async (c) => {
      const user = c.get("user");
      if (!(await allowed(`phone-call-ctrl:${user.id}`, CALL_CONTROLS)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const { orgId, callId } = c.req.valid("param");
      const options = c.req.valid("json") ?? {};
      return c.json(await takeOverPhoneCall(phone(), user.id, orgId, callId, options), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/phone-calls/{callId}/recording",
      tags: ["Phone calls"],
      security,
      summary: "Stream the stored audio recording of an ended phone call",
      request: { params: OrgParams.extend({ callId: z.uuid() }) },
      responses: {
        200: { description: "Audio recording stream" },
        206: { description: "Partial audio recording stream" },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const { bytes, contentType } = await phoneCallRecording(phone(), c.get("user").id, orgId, callId);
      return rangedResponse(bytes, c.req.header("range"), {
        "content-type": contentType,
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/phone-caller-id",
      tags: ["Phone calls"],
      security,
      summary: "Your own number and its Verified Caller ID state for this workspace's line",
      request: { params: OrgParams },
      responses: { 200: json(CallerIdProfile), ...errors },
    }),
    async (c) => c.json(await myPhoneProfile(phone(), c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/phone-caller-id/verify",
      tags: ["Phone calls"],
      security,
      summary: "Start 1-step verification to make eligible calls display your own phone number",
      request: {
        params: OrgParams,
        body: body(z.object({ number: z.string().trim().min(6).max(40) })),
      },
      responses: {
        200: json(z.object({ number: z.string(), code: z.string(), expiresAt: z.string() })),
        ...errors,
        ...tooMany,
      },
    }),
    async (c) => {
      const user = c.get("user");
      if (!(await allowed(`phone-verify:${user.id}`, VERIFY_CALLER_ID)))
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const { orgId } = c.req.valid("param");
      return c.json(await startPhoneCallerIdVerification(phone(), user.id, orgId, c.req.valid("json").number), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/account/phone",
      tags: ["Phone calls"],
      security,
      summary: "Your own number for “Me ligue”",
      responses: { 200: json(z.object({ number: z.string().nullable() })), ...errors },
    }),
    async (c) => c.json({ number: await myPhoneNumber({ db }, c.get("user").id) }, 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/account/phone",
      tags: ["Phone calls"],
      security,
      summary: "Save or forget your own number for “Me ligue”",
      description: "E.164, with the country code (400 `phone.number_invalid`); null forgets it. Yours alone.",
      request: { body: body(z.object({ number: z.string().trim().max(40).nullable() })) },
      responses: { 200: json(z.object({ number: z.string().nullable() })), ...errors },
    }),
    async (c) => c.json({ number: await saveMyPhoneNumber({ db }, c.get("user").id, c.req.valid("json").number) }, 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/account/phone/caller-id",
      tags: ["Phone calls"],
      security,
      summary: "Enable or disable calling with your verified number on eligible destinations",
      request: { body: body(z.object({ enabled: z.boolean() })) },
      responses: { 200: json(z.object({ useAsCallerId: z.boolean() })), ...errors },
    }),
    async (c) => c.json(await setUseMyCallerId({ db }, c.get("user").id, c.req.valid("json").enabled), 200),
  );

  return app;
}
