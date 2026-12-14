import { runPerson } from "./authority";
import {
  type CrmActor,
  type CrmDedupeMode,
  type CrmDeps,
  createCrmCompany,
  createCrmContact,
  linkWhatsAppChatToContact,
  listCrmCompanies,
  listCrmContacts,
  updateCrmCompany,
  updateCrmContact,
} from "./crm";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { stepOutcomeOf } from "./step-outcome";
import type { ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";

/**
 * Agent tools for internal CRM contacts, companies, and WhatsApp links
 * (`docs/adr/doug-0088-flexible-crm-boards.md`).
 * All external contact/company/WhatsApp text returned to agents is wrapped inside `untrustedBlock`.
 * No hard-delete tools are exposed to agents.
 */

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const refusal = (content: string): ToolOutput => ({ content, isError: true });
const explained = (error: unknown) =>
  error instanceof ValidationError ||
  error instanceof ForbiddenError ||
  error instanceof NotFoundError ||
  error instanceof ConflictError;
const guard = async (run: () => Promise<ToolOutput>): Promise<ToolOutput> => {
  try {
    return await run();
  } catch (error) {
    if (explained(error)) return refusal(`Not done: ${(error as Error).message}`);
    throw error;
  }
};

async function actorFor(ctx: { db: CrmDeps["db"]; orgId: string; agentId: string; runId?: string }): Promise<CrmActor> {
  const onBehalfOfUserId = ctx.runId ? await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null) : null;
  return { type: "agent", agentId: ctx.agentId, onBehalfOfUserId };
}

const withDb = (deps: Omit<CrmDeps, "db">, ctx: { db: CrmDeps["db"] }): CrmDeps => ({ ...deps, db: ctx.db });

export function createCrmToolSource(deps: Omit<CrmDeps, "db">): ToolSource {
  const searchContacts: ToolDefinition = {
    name: "crm_search_contacts",
    description: "Search CRM contacts in this workspace by name, email, phone, WhatsApp JID, company, tag, or owner.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string" },
        company_id: { type: "string" },
        tag: { type: "string" },
        owner_user_id: { type: "string" },
        archived: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.q ? `Search contacts for ${str(input.q)}` : "Search CRM contacts" }),
    execute: (input, ctx) =>
      guard(async () => {
        const res = await listCrmContacts(ctx.db, await actorFor(ctx), ctx.orgId, {
          ...(typeof input.q === "string" && { q: input.q }),
          ...(typeof input.company_id === "string" && { companyId: input.company_id }),
          ...(typeof input.tag === "string" && { tag: input.tag }),
          ...(typeof input.owner_user_id === "string" && { ownerUserId: input.owner_user_id }),
          ...(typeof input.archived === "boolean" && { archived: input.archived }),
          ...(typeof input.limit === "number" && { limit: input.limit }),
          ...(typeof input.offset === "number" && { offset: input.offset }),
        });
        if (res.contacts.length === 0) {
          return {
            content: "No matching CRM contacts found.",
            data: { total: 0, outcome: stepOutcomeOf("results_found", 0) },
          };
        }
        const lines = res.contacts.map((c) => {
          const bits = [
            c.companyName ? `company: ${c.companyName}` : "",
            c.email ? `email: ${c.email}` : "",
            c.phone ? `phone: ${c.phone}` : "",
            c.whatsappJid ? `wa: ${c.whatsappJid}` : "",
            c.role ? `role: ${c.role}` : "",
            c.tags.length ? `tags: ${c.tags.join(", ")}` : "",
            `${c.cardCount} cards`,
          ].filter(Boolean);
          return `- ${c.name} (contact id ${c.id})${bits.length ? ` [${bits.join("; ")}]` : ""}`;
        });
        return {
          content: `Found ${res.total} CRM contacts (showing ${res.contacts.length}):\n${untrustedBlock("crm", lines.join("\n"), 8000)}`,
          data: {
            total: res.total,
            hasMore: res.hasMore,
            outcome: stepOutcomeOf("results_found", res.contacts.length),
          },
        };
      }),
  };

  const saveContact: ToolDefinition = {
    name: "crm_save_contact",
    description:
      "Create or update a CRM contact. Send contact_id to update an existing contact (including archived: true/false), or omit contact_id to create/dedupe ('merge' by default matches email/phone/WhatsApp JID).",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string" },
        name: { type: "string" },
        company_id: { type: ["string", "null"] },
        email: { type: ["string", "null"] },
        phone: { type: ["string", "null"] },
        whatsapp_jid: { type: ["string", "null"] },
        role: { type: ["string", "null"] },
        source: { type: ["string", "null"] },
        tags: { type: "array", items: { type: "string" } },
        values: { type: "object", additionalProperties: true },
        owner_user_id: { type: ["string", "null"] },
        archived: { type: "boolean" },
        dedupe: { type: "string", enum: ["merge", "error", "allow"] },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.contact_id ? "Update CRM contact" : `Save contact ${str(input.name)}` }),
    execute: (input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const cd = withDb(deps, ctx);
        const values =
          input.values && typeof input.values === "object" && !Array.isArray(input.values)
            ? (input.values as Record<string, unknown>)
            : undefined;
        if (str(input.contact_id)) {
          const contact = await updateCrmContact(cd, actor, ctx.orgId, str(input.contact_id), {
            ...(typeof input.name === "string" && { name: input.name }),
            ...((typeof input.company_id === "string" || input.company_id === null) && {
              companyId: input.company_id as string | null,
            }),
            ...((typeof input.email === "string" || input.email === null) && { email: input.email as string | null }),
            ...((typeof input.phone === "string" || input.phone === null) && { phone: input.phone as string | null }),
            ...((typeof input.whatsapp_jid === "string" || input.whatsapp_jid === null) && {
              whatsappJid: input.whatsapp_jid as string | null,
            }),
            ...((typeof input.role === "string" || input.role === null) && { role: input.role as string | null }),
            ...((typeof input.source === "string" || input.source === null) && {
              source: input.source as string | null,
            }),
            ...(Array.isArray(input.tags) && { tags: strings(input.tags) }),
            ...(values !== undefined && { values }),
            ...((typeof input.owner_user_id === "string" || input.owner_user_id === null) && {
              ownerUserId: input.owner_user_id as string | null,
            }),
            ...(typeof input.archived === "boolean" && { archived: input.archived }),
          });
          return {
            content: `Saved CRM contact:\n${untrustedBlock("crm", `${contact.name} (contact id ${contact.id})`, 1000)}`,
            data: { contactId: contact.id },
          };
        }
        if (!str(input.name)) return refusal("Provide name to create a CRM contact, or contact_id to update one.");
        const contact = await createCrmContact(cd, actor, ctx.orgId, {
          name: str(input.name),
          ...((typeof input.company_id === "string" || input.company_id === null) && {
            companyId: input.company_id as string | null,
          }),
          ...((typeof input.email === "string" || input.email === null) && { email: input.email as string | null }),
          ...((typeof input.phone === "string" || input.phone === null) && { phone: input.phone as string | null }),
          ...((typeof input.whatsapp_jid === "string" || input.whatsapp_jid === null) && {
            whatsappJid: input.whatsapp_jid as string | null,
          }),
          ...((typeof input.role === "string" || input.role === null) && { role: input.role as string | null }),
          ...((typeof input.source === "string" || input.source === null) && { source: input.source as string | null }),
          ...(Array.isArray(input.tags) && { tags: strings(input.tags) }),
          ...(values !== undefined && { values }),
          ...((typeof input.owner_user_id === "string" || input.owner_user_id === null) && {
            ownerUserId: input.owner_user_id as string | null,
          }),
          dedupe: (typeof input.dedupe === "string" ? input.dedupe : "merge") as CrmDedupeMode,
        });
        return {
          content: `${contact.merged ? "Merged into existing" : "Created"} CRM contact:\n${untrustedBlock("crm", `${contact.name} (contact id ${contact.id})`, 1000)}`,
          data: { contactId: contact.id, merged: Boolean(contact.merged) },
        };
      }),
  };

  const searchCompanies: ToolDefinition = {
    name: "crm_search_companies",
    description: "Search CRM companies in this workspace by name, domain, or segment.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string" },
        archived: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.q ? `Search companies for ${str(input.q)}` : "Search CRM companies" }),
    execute: (input, ctx) =>
      guard(async () => {
        const res = await listCrmCompanies(ctx.db, await actorFor(ctx), ctx.orgId, {
          ...(typeof input.q === "string" && { q: input.q }),
          ...(typeof input.archived === "boolean" && { archived: input.archived }),
          ...(typeof input.limit === "number" && { limit: input.limit }),
          ...(typeof input.offset === "number" && { offset: input.offset }),
        });
        if (res.companies.length === 0) {
          return {
            content: "No matching CRM companies found.",
            data: { total: 0, outcome: stepOutcomeOf("results_found", 0) },
          };
        }
        const lines = res.companies.map((c) => {
          const bits = [
            c.domain ? `domain: ${c.domain}` : "",
            c.segment ? `segment: ${c.segment}` : "",
            `${c.contactCount} contacts`,
            `${c.cardCount} cards`,
          ].filter(Boolean);
          return `- ${c.name} (company id ${c.id})${bits.length ? ` [${bits.join("; ")}]` : ""}`;
        });
        return {
          content: `Found ${res.total} CRM companies (showing ${res.companies.length}):\n${untrustedBlock("crm", lines.join("\n"), 8000)}`,
          data: {
            total: res.total,
            hasMore: res.hasMore,
            outcome: stepOutcomeOf("results_found", res.companies.length),
          },
        };
      }),
  };

  const saveCompany: ToolDefinition = {
    name: "crm_save_company",
    description: "Create or update a CRM company (send company_id to update, omit to create).",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        company_id: { type: "string" },
        name: { type: "string" },
        domain: { type: ["string", "null"] },
        segment: { type: ["string", "null"] },
        notes: { type: "string" },
        values: { type: "object", additionalProperties: true },
        owner_user_id: { type: ["string", "null"] },
        archived: { type: "boolean" },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.company_id ? "Update CRM company" : `Save company ${str(input.name)}` }),
    execute: (input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const cd = withDb(deps, ctx);
        const values =
          input.values && typeof input.values === "object" && !Array.isArray(input.values)
            ? (input.values as Record<string, unknown>)
            : undefined;
        if (str(input.company_id)) {
          const company = await updateCrmCompany(cd, actor, ctx.orgId, str(input.company_id), {
            ...(typeof input.name === "string" && { name: input.name }),
            ...((typeof input.domain === "string" || input.domain === null) && {
              domain: input.domain as string | null,
            }),
            ...((typeof input.segment === "string" || input.segment === null) && {
              segment: input.segment as string | null,
            }),
            ...(typeof input.notes === "string" && { notes: input.notes }),
            ...(values !== undefined && { values }),
            ...((typeof input.owner_user_id === "string" || input.owner_user_id === null) && {
              ownerUserId: input.owner_user_id as string | null,
            }),
            ...(typeof input.archived === "boolean" && { archived: input.archived }),
          });
          return {
            content: `Saved CRM company:\n${untrustedBlock("crm", `${company.name} (company id ${company.id})`, 1000)}`,
            data: { companyId: company.id },
          };
        }
        if (!str(input.name)) return refusal("Provide name to create a CRM company, or company_id to update one.");
        const company = await createCrmCompany(cd, actor, ctx.orgId, {
          name: str(input.name),
          ...((typeof input.domain === "string" || input.domain === null) && { domain: input.domain as string | null }),
          ...((typeof input.segment === "string" || input.segment === null) && {
            segment: input.segment as string | null,
          }),
          ...(typeof input.notes === "string" && { notes: input.notes }),
          ...(values !== undefined && { values }),
          ...((typeof input.owner_user_id === "string" || input.owner_user_id === null) && {
            ownerUserId: input.owner_user_id as string | null,
          }),
        });
        return {
          content: `Created CRM company:\n${untrustedBlock("crm", `${company.name} (company id ${company.id})`, 1000)}`,
          data: { companyId: company.id },
        };
      }),
  };

  const linkWhatsApp: ToolDefinition = {
    name: "crm_link_whatsapp",
    description: "Link (or unlink with contact_id: null) an accessible WhatsApp conversation to a CRM contact.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["chat_id", "contact_id"],
      properties: {
        chat_id: { type: "string" },
        contact_id: { type: ["string", "null"] },
      },
      additionalProperties: false,
    },
    describe: () => ({ title: "Link WhatsApp chat to CRM contact" }),
    execute: (input, ctx) =>
      guard(async () => {
        const contactId = input.contact_id === null ? null : str(input.contact_id);
        const res = await linkWhatsAppChatToContact(
          withDb(deps, ctx),
          await actorFor(ctx),
          ctx.orgId,
          str(input.chat_id),
          contactId || null,
        );
        const summary = res.contact
          ? `Linked WhatsApp chat "${res.chat.name}" (${res.chat.jid}) to contact ${res.contact.name} (${res.contact.id}).`
          : `Unlinked WhatsApp chat "${res.chat.name}" (${res.chat.jid}) from CRM contact.`;
        return {
          content: untrustedBlock("crm", summary, 1000),
          data: { chatId: res.chat.id, contactId: res.contact?.id ?? null },
        };
      }),
  };

  const tools = [searchContacts, saveContact, searchCompanies, saveCompany, linkWhatsApp];
  return { name: "crm", tools: async () => tools };
}
