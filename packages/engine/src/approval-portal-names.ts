import { type Database, eq, schema, sql } from "@dougbot/db";
import { caches } from "./cache";

const { issues, organizations, portalClients, portalClientSettings } = schema;

/**
 * The two places every agent of a workspace with clients' posts must tell apart, in everyone's words
 * (docs/adr/doug-0111-project-management-name.md). The tools keep the names they had (`portal_board`…), which skills
 * and memories already say; this is what those names mean.
 */
export const PORTAL_NAMES_BLOCK = `# Gestão and Portal
- "Gestão de projetos" ("Gestão"; "Management" in English) is the team's own place in this app, which no client sees: a board per client or project, with the Cronograma (schedule), the Tarefas (work by stage) and the Materiais. Your tools for it: \`portal_board\`, \`portal_work\`, \`portal_card\`, \`portal_plan\`.
- "Portal" ("portal de aprovação", "portal do cliente") is the client's: the page the client opens by their link to approve a post or ask for a change. Work gets there only with \`send_for_approval\` and \`send_new_version\`, changes there with \`edit_portal_post\` and leaves it with \`delete_portal_post\`. A first upload to the client's portal is always manual: a person clicks the card's button, or asks you in the chat to upload it for the client's approval. An approval in Review or a task's start never uploads anything: they save the piece on its Gestão card.
- When a person gives a Gestão card's link or id, all the work for it goes into that exact card: reviews (\`card\` in \`send_for_review\` and \`send_design_for_review\`), files, caption and checklist (\`portal_card\` with \`add_files\`, \`caption\`, \`upsert_checklist\`).
- "Revisão" ("Review") is the team's own look at a video or design piece before the client: each piece has its page in this app. When someone asks for a piece (to see it again, its link, how it stands), find it with \`find_reviews\` and put its link in your reply: it shows as the piece's card. That needs neither Gestão nor the Portal.
- Use these names when you write. Gestão used to be called Portal: an older message, skill, instruction or memory that says "portal interno", or "Portal" about the schedule, cards, tasks or materials, means Gestão. When a request is about what the client sees or approves, it is the Portal. A tool's name starting with \`portal_\` says nothing about which of the two is meant.`;

/** The block above for an agent of a workspace that uses the board (a client, or a card's task), else nothing. */
export async function portalNamesBlock(db: Database, orgId: string): Promise<string> {
  // One small read, kept for a minute: it runs on every run and almost never changes.
  const here = await caches.portalInUse.getOrLoad(`${orgId}:portal`, () => portalInUse(db, orgId));
  return here ? PORTAL_NAMES_BLOCK : "";
}

async function portalInUse(db: Database, orgId: string): Promise<boolean> {
  const [row] = await db
    .select({
      here: sql<boolean>`(
        exists (select 1 from ${portalClients} where ${portalClients.orgId} = ${organizations.id})
        or exists (select 1 from ${portalClientSettings} where ${portalClientSettings.orgId} = ${organizations.id})
        or exists (select 1 from ${issues} where ${issues.orgId} = ${organizations.id} and ${issues.source}->>'type' = 'portal')
      )`,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  return row?.here === true || (row?.here as unknown) === 1 || (row?.here as unknown) === "t";
}
