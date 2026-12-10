import { attachmentDisposition } from "@dougbot/engine/artifacts";
import type { MailDeps } from "@dougbot/engine/mail/accounts";
import {
  agentMailAttachment,
  agentMailboxView,
  createAgentMailbox,
  listAgentMail,
  readAgentMail,
  removeAgentMailbox,
  restoreAgentMailRoutine,
} from "@dougbot/engine/mail/agent-mailbox";
import type { RoutineDeps } from "@dougbot/engine/routines";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Agents"];

const AgentParams = OrgParams.extend({ agentId: z.uuid().openapi({ param: { name: "agentId", in: "path" } }) });
const MessageParams = AgentParams.extend({
  messageId: z.uuid().openapi({ param: { name: "messageId", in: "path" } }),
});

const Address = z.object({ name: z.string().optional(), address: z.string() }).openapi("AgentMailAddress");

const Mailbox = z
  .object({
    available: z
      .boolean()
      .openapi({ description: "Whether this server gives agents mailboxes (`AGENT_MAIL_DOMAIN`)." }),
    domain: z.string().nullable(),
    sends: z.boolean().openapi({ description: "Whether replies can go out (the server's email sender delivers)." }),
    suggested: z.string().nullable().openapi({ description: "A free address to offer when there is no mailbox yet." }),
    workspacePart: z.string().nullable().openapi({
      description:
        "The workspace's part every new address here ends with (`acme` in `rosa.acme@…`), unique on the server; null with a mailbox or when mailboxes are off.",
    }),
    mailbox: z
      .object({
        accountId: z.uuid(),
        address: z.string(),
        unread: z.number().int(),
        routine: z
          .object({ id: z.uuid(), active: z.boolean() })
          .nullable()
          .openapi({ description: "The routine that wakes the agent on each message; null when there is none." }),
      })
      .nullable(),
  })
  .openapi("AgentMailbox");

const Attachment = z.object({
  index: z.number().int(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number().int(),
});

const Item = z
  .object({
    id: z.uuid(),
    folder: z.string(),
    from: Address.nullable(),
    to: z.array(Address),
    subject: z.string(),
    date: z.string(),
    snippet: z.string(),
    unread: z.boolean(),
    attachments: z.array(Attachment),
  })
  .openapi("AgentMailItem");

const Message = Item.extend({ text: z.string(), cc: z.array(Address), replyTo: z.array(Address) }).openapi(
  "AgentMailMessage",
);

const RoutineText = z
  .object({
    name: z.string().max(120).optional(),
    prompt: z.string().max(10_000).optional(),
  })
  .optional()
  .openapi({ description: "The routine's name and what it asks, in your words; absent: a default in English." });

/**
 * An agent's own mailbox (docs/adr/doug-0134-agent-mailbox.md): its address, the routine that wakes it on each
 * message, and what arrived. Who manages the agent.
 */
export function agentMailRoutes(deps: AppDeps) {
  const { db, config, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const mail: MailDeps & { routines: RoutineDeps } = {
    db,
    keyWrappers: [adapters.keyWrapper, ...adapters.legacyKeyWrappers],
    mail: adapters.mail,
    publicUrl: config.PUBLIC_URL,
    routines: { db, pubsub: adapters.pubsub, mail: adapters.mail },
  };
  const path = "/organizations/{orgId}/agents/{agentId}/mailbox";

  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "The agent's own mailbox",
      description: "Who manages the agent. `available` false: this server gives agents no mailboxes.",
      request: { params: AgentParams },
      responses: { 200: json(Mailbox), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await agentMailboxView(mail, c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path,
      tags,
      security,
      summary: "Give the agent its own email address",
      description:
        "Who manages the agent. `local` is the agent's part, before the workspace's (`rosa` in `rosa.acme@…`: letters, numbers, hyphens, underscores, up to 32); absent: the suggested one. The agent may read, draft, organize and send there (a send asks a person, as in any mailbox), and a routine wakes it on each message. 409 `agent_mail.address_taken` when the address is someone else's.",
      request: {
        params: AgentParams,
        body: body(z.object({ local: z.string().max(64).nullable().optional(), routine: RoutineText })),
      },
      responses: { 200: json(Mailbox), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await createAgentMailbox(mail, c.get("user").id, orgId, agentId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: `${path}/routine`,
      tags,
      security,
      summary: "Make again the routine that wakes the agent on each message",
      description: "Who manages the agent; nothing changes when the mailbox has its routine.",
      request: { params: AgentParams, body: body(z.object({ routine: RoutineText })) },
      responses: { 200: json(Mailbox), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(
        await restoreAgentMailRoutine(mail, c.get("user").id, orgId, agentId, c.req.valid("json").routine),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path,
      tags,
      security,
      summary: "Take the agent's mailbox away",
      description: "Who manages the agent. Its routines, its access and its messages go; the address is free again.",
      request: { params: AgentParams },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      await removeAgentMailbox(mail, c.get("user").id, orgId, agentId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: `${path}/messages`,
      tags,
      security,
      summary: "What arrived in the agent's mailbox",
      description: "Who manages the agent. Newest first; `q` looks in the sender, subject and text.",
      request: {
        params: AgentParams,
        query: z.object({
          folder: z.enum(["inbox", "sent", "drafts", "archive", "trash"]).optional(),
          q: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        }),
      },
      responses: { 200: json(z.object({ messages: z.array(Item) })), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const messages = await listAgentMail(mail, c.get("user").id, orgId, agentId, c.req.valid("query"));
      return c.json({ messages }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: `${path}/messages/{messageId}`,
      tags,
      security,
      summary: "One message of the agent's mailbox",
      description: "Who manages the agent. Opening it marks it read.",
      request: { params: MessageParams },
      responses: { 200: json(Message), ...errors },
    }),
    async (c) => {
      const { orgId, agentId, messageId } = c.req.valid("param");
      return c.json(await readAgentMail(mail, c.get("user").id, orgId, agentId, messageId), 200);
    },
  );

  // An attachment's bytes, always as a download: a mailed page never runs on this site.
  app.get("/organizations/:orgId/agents/:agentId/mailbox/messages/:messageId/attachments/:index", async (c) => {
    const index = Number(c.req.param("index"));
    if (!Number.isInteger(index) || index < 0 || index > 1000) return c.json({ error: "not found" }, 404);
    const file = await agentMailAttachment(
      mail,
      c.get("user").id,
      c.req.param("orgId"),
      c.req.param("agentId"),
      c.req.param("messageId"),
      index,
    );
    return new Response(file.data, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": attachmentDisposition(file.filename),
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
        "cache-control": "private, no-store",
      },
    });
  });

  return app;
}
