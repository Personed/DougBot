import {
  type CrmActor,
  type CrmDeps,
  createCrmCompany,
  createCrmContact,
  deleteCrmCompany,
  deleteCrmContact,
  exportCrmContactsCsv,
  findDuplicateContacts,
  getCrmCompany,
  getCrmContact,
  getWhatsAppChatCrm,
  importCrmContactsCsv,
  linkWhatsAppChatToContact,
  listCrmCompanies,
  listCrmContacts,
  mergeCrmContacts,
  updateCrmCompany,
  updateCrmContact,
} from "@dougbot/engine/crm";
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

/** Internal CRM routes: companies, contacts, merge, CSV import/export, and WhatsApp links (`docs/adr/doug-0088-flexible-crm-boards.md`). */
const tags = ["CRM"];

const id = (name: string) => z.uuid().openapi({ param: { name, in: "path" } });
const CompanyParams = OrgParams.extend({ companyId: id("companyId") });
const ContactParams = OrgParams.extend({ contactId: id("contactId") });
const ChatParams = OrgParams.extend({ chatId: id("chatId") });

const CrmCompany = z
  .object({
    id: z.string(),
    name: z.string(),
    domain: z.string().nullable(),
    segment: z.string().nullable(),
    notes: z.string(),
    values: z.record(z.string(), z.unknown()),
    ownerUserId: z.string().nullable(),
    archivedAt: z.string().nullable(),
    contactCount: z.number().int(),
    cardCount: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("CrmCompany");

const CrmContact = z
  .object({
    id: z.string(),
    companyId: z.string().nullable(),
    companyName: z.string().nullable(),
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    whatsappJid: z.string().nullable(),
    role: z.string().nullable(),
    source: z.string().nullable(),
    tags: z.array(z.string()),
    values: z.record(z.string(), z.unknown()),
    ownerUserId: z.string().nullable(),
    archivedAt: z.string().nullable(),
    cardCount: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("CrmContact");

const CrmLinkedCard = z.object({
  id: z.string(),
  boardId: z.string(),
  boardName: z.string(),
  listId: z.string(),
  listName: z.string(),
  title: z.string(),
  done: z.boolean(),
  archivedAt: z.string().nullable(),
  values: z.record(z.string(), z.unknown()),
  updatedAt: z.string(),
});

const CrmLinkedWhatsAppChat = z.object({
  id: z.string(),
  accountId: z.string(),
  accountLabel: z.string(),
  jid: z.string(),
  name: z.string(),
  lastAt: z.string().nullable(),
  lastText: z.string(),
});

const CrmTimelineItem = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("card_activity"),
    id: z.string(),
    at: z.string(),
    boardId: z.string(),
    boardName: z.string(),
    cardId: z.string(),
    cardTitle: z.string(),
    actorType: z.enum(["person", "agent", "system"]),
    actorId: z.string(),
    activityKind: z.string(),
    diff: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("whatsapp_chat"),
    id: z.string(),
    at: z.string(),
    chatId: z.string(),
    accountId: z.string(),
    accountLabel: z.string(),
    jid: z.string(),
    name: z.string(),
    lastText: z.string(),
  }),
]);

const CrmCompanyDetail = CrmCompany.extend({
  contacts: z.array(CrmContact),
  cards: z.array(CrmLinkedCard),
}).openapi("CrmCompanyDetail");

const CrmContactDetail = CrmContact.extend({
  company: CrmCompany.nullable(),
  cards: z.array(CrmLinkedCard),
  whatsappChats: z.array(CrmLinkedWhatsAppChat),
  timeline: z.array(CrmTimelineItem),
}).openapi("CrmContactDetail");

const CrmWhatsAppContext = z
  .object({
    chat: z.object({
      id: z.string(),
      accountId: z.string(),
      jid: z.string(),
      name: z.string(),
      crmContactId: z.string().nullable(),
    }),
    contact: CrmContact.nullable(),
    company: CrmCompany.nullable(),
    cards: z.array(CrmLinkedCard),
    suggestedContacts: z.array(CrmContact),
  })
  .openapi("CrmWhatsAppContext");

const DedupeMode = z.enum(["merge", "error", "allow"]);
const boolQuery = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();

export function crmRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const { db } = deps;
  const cd: CrmDeps = { db, pubsub: deps.adapters.pubsub };
  const me = (userId: string): CrmActor => ({ type: "person", userId });

  // ── Companies ────────────────────────────────────────────────────────────────────────

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/companies",
      tags,
      security,
      summary: "List CRM companies",
      request: {
        params: OrgParams,
        query: z.object({
          q: z.string().max(200).optional(),
          archived: boolQuery,
          limit: z.coerce.number().int().min(1).max(200).optional(),
          offset: z.coerce.number().int().min(0).optional(),
        }),
      },
      responses: {
        200: json(z.object({ companies: z.array(CrmCompany), total: z.number().int(), hasMore: z.boolean() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await listCrmCompanies(db, me(c.get("user").id), orgId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/crm/companies",
      tags,
      security,
      summary: "Create a CRM company",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: z.string().min(1).max(300),
            domain: z.string().max(200).nullable().optional(),
            segment: z.string().max(200).nullable().optional(),
            notes: z.string().max(40000).optional(),
            values: z.record(z.string(), z.unknown()).optional(),
            ownerUserId: z.string().max(120).nullable().optional(),
          }),
        ),
      },
      responses: { 201: json(CrmCompany, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createCrmCompany(cd, me(c.get("user").id), orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/companies/{companyId}",
      tags,
      security,
      summary: "Read a CRM company with linked contacts and visible cards",
      request: { params: CompanyParams },
      responses: { 200: json(CrmCompanyDetail), ...errors },
    }),
    async (c) => {
      const { orgId, companyId } = c.req.valid("param");
      return c.json(await getCrmCompany(db, me(c.get("user").id), orgId, companyId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/crm/companies/{companyId}",
      tags,
      security,
      summary: "Update or archive a CRM company",
      request: {
        params: CompanyParams,
        body: body(
          z.object({
            name: z.string().min(1).max(300).optional(),
            domain: z.string().max(200).nullable().optional(),
            segment: z.string().max(200).nullable().optional(),
            notes: z.string().max(40000).optional(),
            values: z.record(z.string(), z.unknown()).optional(),
            ownerUserId: z.string().max(120).nullable().optional(),
            archived: z.boolean().optional(),
          }),
        ),
      },
      responses: { 200: json(CrmCompany), ...errors },
    }),
    async (c) => {
      const { orgId, companyId } = c.req.valid("param");
      return c.json(await updateCrmCompany(cd, me(c.get("user").id), orgId, companyId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/crm/companies/{companyId}",
      tags,
      security,
      summary: "Delete a CRM company",
      request: { params: CompanyParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, companyId } = c.req.valid("param");
      await deleteCrmCompany(cd, me(c.get("user").id), orgId, companyId);
      return c.body(null, 204);
    },
  );

  // ── Contacts ─────────────────────────────────────────────────────────────────────────

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/contacts",
      tags,
      security,
      summary: "List CRM contacts",
      request: {
        params: OrgParams,
        query: z.object({
          q: z.string().max(200).optional(),
          companyId: z.uuid().optional(),
          tag: z.string().max(80).optional(),
          ownerUserId: z.string().max(120).optional(),
          archived: boolQuery,
          limit: z.coerce.number().int().min(1).max(200).optional(),
          offset: z.coerce.number().int().min(0).optional(),
        }),
      },
      responses: {
        200: json(z.object({ contacts: z.array(CrmContact), total: z.number().int(), hasMore: z.boolean() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await listCrmContacts(db, me(c.get("user").id), orgId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/contacts/duplicates",
      tags,
      security,
      summary: "Check for duplicate contacts by email, phone or WhatsApp JID",
      request: {
        params: OrgParams,
        query: z.object({
          email: z.string().max(254).optional(),
          phone: z.string().max(64).optional(),
          whatsappJid: z.string().max(160).optional(),
          excludeId: z.uuid().optional(),
        }),
      },
      responses: { 200: json(z.object({ contacts: z.array(CrmContact) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const contacts = await findDuplicateContacts(db, me(c.get("user").id), orgId, c.req.valid("query"));
      return c.json({ contacts }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/contacts/export.csv",
      tags,
      security,
      summary: "Export CRM contacts as CSV",
      request: {
        params: OrgParams,
        query: z.object({ archived: boolQuery }),
      },
      responses: {
        200: {
          description: "CSV export",
          content: { "text/csv": { schema: z.string() } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { filename, csv } = await exportCrmContactsCsv(db, me(c.get("user").id), orgId, c.req.valid("query"));
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="${filename}"`);
      return c.body(csv, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/crm/contacts/import-csv",
      tags,
      security,
      summary: "Import CRM contacts from CSV",
      request: {
        params: OrgParams,
        body: body(z.object({ csv: z.string().min(1).max(2_000_000), dedupe: DedupeMode.optional() })),
      },
      responses: {
        200: json(
          z.object({
            created: z.number().int(),
            merged: z.number().int(),
            skipped: z.number().int(),
            errors: z.array(z.object({ row: z.number().int(), message: z.string() })),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await importCrmContactsCsv(cd, me(c.get("user").id), orgId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/crm/contacts",
      tags,
      security,
      summary: "Create a CRM contact",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: z.string().min(1).max(300),
            companyId: z.uuid().nullable().optional(),
            email: z.string().max(254).nullable().optional(),
            phone: z.string().max(64).nullable().optional(),
            whatsappJid: z.string().max(160).nullable().optional(),
            role: z.string().max(200).nullable().optional(),
            source: z.string().max(200).nullable().optional(),
            tags: z.array(z.string().max(80)).max(30).optional(),
            values: z.record(z.string(), z.unknown()).optional(),
            ownerUserId: z.string().max(120).nullable().optional(),
            dedupe: DedupeMode.optional(),
          }),
        ),
      },
      responses: { 201: json(CrmContact.extend({ merged: z.boolean().optional() }), "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createCrmContact(cd, me(c.get("user").id), orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/contacts/{contactId}",
      tags,
      security,
      summary: "Read a CRM contact with unified timeline (visible board cards, activity, WhatsApp chats)",
      request: { params: ContactParams },
      responses: { 200: json(CrmContactDetail), ...errors },
    }),
    async (c) => {
      const { orgId, contactId } = c.req.valid("param");
      return c.json(await getCrmContact(db, me(c.get("user").id), orgId, contactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/crm/contacts/{contactId}",
      tags,
      security,
      summary: "Update or archive a CRM contact",
      request: {
        params: ContactParams,
        body: body(
          z.object({
            name: z.string().min(1).max(300).optional(),
            companyId: z.uuid().nullable().optional(),
            email: z.string().max(254).nullable().optional(),
            phone: z.string().max(64).nullable().optional(),
            whatsappJid: z.string().max(160).nullable().optional(),
            role: z.string().max(200).nullable().optional(),
            source: z.string().max(200).nullable().optional(),
            tags: z.array(z.string().max(80)).max(30).optional(),
            values: z.record(z.string(), z.unknown()).optional(),
            ownerUserId: z.string().max(120).nullable().optional(),
            archived: z.boolean().optional(),
          }),
        ),
      },
      responses: { 200: json(CrmContact), ...errors },
    }),
    async (c) => {
      const { orgId, contactId } = c.req.valid("param");
      return c.json(await updateCrmContact(cd, me(c.get("user").id), orgId, contactId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/crm/contacts/{contactId}/merge",
      tags,
      security,
      summary: "Merge this contact into targetId, repointing cards and WhatsApp conversations",
      request: {
        params: ContactParams,
        body: body(z.object({ targetId: z.uuid() })),
      },
      responses: { 200: json(CrmContact), ...errors },
    }),
    async (c) => {
      const { orgId, contactId } = c.req.valid("param");
      const { targetId } = c.req.valid("json");
      return c.json(await mergeCrmContacts(cd, me(c.get("user").id), orgId, contactId, targetId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/crm/contacts/{contactId}",
      tags,
      security,
      summary: "Delete a CRM contact",
      request: { params: ContactParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, contactId } = c.req.valid("param");
      await deleteCrmContact(cd, me(c.get("user").id), orgId, contactId);
      return c.body(null, 204);
    },
  );

  // ── WhatsApp CRM context ─────────────────────────────────────────────────────────────

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/crm/whatsapp-chats/{chatId}",
      tags,
      security,
      summary: "Read CRM context, linked cards and suggested contacts for a WhatsApp chat",
      request: { params: ChatParams },
      responses: { 200: json(CrmWhatsAppContext), ...errors },
    }),
    async (c) => {
      const { orgId, chatId } = c.req.valid("param");
      return c.json(await getWhatsAppChatCrm(db, me(c.get("user").id), orgId, chatId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/crm/whatsapp-chats/{chatId}",
      tags,
      security,
      summary: "Link or unlink a WhatsApp conversation to a CRM contact",
      request: {
        params: ChatParams,
        body: body(z.object({ contactId: z.uuid().nullable() })),
      },
      responses: { 200: json(CrmWhatsAppContext), ...errors },
    }),
    async (c) => {
      const { orgId, chatId } = c.req.valid("param");
      return c.json(
        await linkWhatsAppChatToContact(cd, me(c.get("user").id), orgId, chatId, c.req.valid("json").contactId),
        200,
      );
    },
  );

  return app;
}
