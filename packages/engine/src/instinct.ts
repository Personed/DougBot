import { type Database, type Executor, eq, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError } from "./errors";
import { can, getMembership, requirePermission } from "./organizations";
import { setPurchaseLimit } from "./purchases";

/**
 * Instinct mode (docs/adr/doug-0080-instinct-mode.md): the workspace's agents solve instead of asking leave. One switch
 * per workspace (`organization_settings.instinct_mode`), on by default, read on every run, so turning it off or on
 * takes effect on the next run with no restart and nothing lost. What it moves, and only that:
 *
 * - What every agent reads (`instinctBlock`, in "# How to reply" from `buildRunContext`): settle what can be undone,
 *   ask only for what is really the person's, truth with its label, the conclusion first.
 * - The turn's end (`continuationVerdict`'s `leave`, ADR 0097): a reply that only asks leave for the work asked, or a
 *   step of it that can be undone, is held back once and the run goes and does it (`INSTINCT_NUDGE`).
 * - One check-in (`sweepInstinctCheckIns`, `instinct-check-in.ts`): a question the agent left unanswered for 10 to 29 hours gets one notice that
 *   wakes it, inside the person's day, at most twice a day per person.
 *
 * It never lifts an approval card: money, a send or a post in someone's name, a delete, a merge or a deploy still ask
 * as the agent's approvals level says (ADR 0173), and an agent set to always ask keeps asking.
 */

const { organizationSettings } = schema;

/** A workspace with no settings row is in instinct mode. */
export const INSTINCT_DEFAULT = true;

/** The cache key `setInstinctMode` and `updateOrgSettings` drop when the switch changes. */
export const instinctModeCacheKey = (orgId: string) => `${orgId}:instinct`;

/** Whether the workspace is in instinct mode (cached per org and invalidated on change so the switch holds at once). */
export async function instinctModeOf(db: Executor, orgId: string): Promise<boolean> {
  return caches.orgs.getOrLoad(instinctModeCacheKey(orgId), async () => {
    const [row] = await db
      .select({ on: organizationSettings.instinctMode })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId));
    return row?.on ?? INSTINCT_DEFAULT;
  }) as Promise<boolean>;
}

export interface InstinctModeView {
  on: boolean;
  /** The owner's purchase rule's limit for one purchase, in cents; null: every purchase asks (`purchases.ts`). */
  purchaseLimitCents: number | null;
  /** Owners and administrators: the switch moves every agent of the workspace, a private one too. */
  canEdit: boolean;
}

/** The switch as Configurações › Geral shows it: read by who configures the workspace. */
export async function getInstinctMode(db: Database, userId: string, orgId: string): Promise<InstinctModeView> {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  if (!can(membership, "configure")) throw new ForbiddenError("You can't see this workspace's settings");
  const [row] = await db
    .select({ cents: organizationSettings.purchaseLimitCents })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return {
    on: await instinctModeOf(db, orgId),
    purchaseLimitCents: row?.cents ?? null,
    canEdit: can(membership, "administrator"),
  };
}

/**
 * Turns instinct mode on or off. Owners and administrators (`administrator`), as the workspace's approvals level: it
 * moves every agent, a private one too.
 */
export async function setInstinctMode(
  db: Database,
  actorId: string,
  orgId: string,
  input: boolean | { on?: boolean; purchaseLimitCents?: number | null },
): Promise<InstinctModeView> {
  const change = typeof input === "boolean" ? { on: input } : input;
  await requirePermission(db, actorId, orgId, "administrator");
  await db.transaction(async (tx) => {
    if (change.on !== undefined) {
      const on = change.on;
      await tx
        .insert(organizationSettings)
        .values({ orgId, instinctMode: on })
        .onConflictDoUpdate({ target: organizationSettings.orgId, set: { instinctMode: on, updatedAt: new Date() } });
      await recordAudit(tx, {
        orgId,
        ...actingFor(actorId),
        action: "organization.instinct_mode",
        target: { type: "organization", id: orgId },
        details: { on },
      });
    }
    if (change.purchaseLimitCents !== undefined) await setPurchaseLimit(tx, actorId, orgId, change.purchaseLimitCents);
  });
  caches.orgs.delete(instinctModeCacheKey(orgId));
  return getInstinctMode(db, actorId, orgId);
}

// ── What the agents read ─────────────────────────────────────────────────────

/**
 * "# Instinct mode" (docs/adr/doug-0080-instinct-mode.md, trimmed in docs/adr/doug-0098-agent-communication-policy.md),
 * for an agent whose approvals level isn't `always` in a workspace in instinct mode. General proactive conduct lives
 * in `AGENT_CONDUCT_POLICY`; this block carries only the instinct toggle's exclusive deltas.
 */
export function instinctBlock(personal: boolean): string {
  return [
    "# Instinct mode",
    `- Settle reversible details ${personal ? "the person" : "people here"} left open with sensible defaults, state your assumption briefly, and deliver.`,
    "- Matter of taste (pace, tone, layout): send the two best versions and one line on how they differ.",
    "- Own mistakes unprompted: 'Quick correction:' (in their language), the fact and the fix.",
  ].join("\n");
}

/**
 * What a run reads when its reply only asked leave for something it could settle itself (`leave`, held back: nobody saw
 * it). Once per run: asked again, the question goes out as it is.
 */
export const INSTINCT_NUDGE =
  "Instinct mode: your reply asked leave for something you can settle yourself. Don't ask: do it now with what you have (your tools, the browser, the web, code on your computer, a free tool), take the sensible option where one is open (for a matter of taste, make two versions and send both) and say in a few words what you assumed, then tell them it is done. Ask first only where # Approvals has you ask (spending money, sending or posting in someone's name outside the team, or something that can't be undone).";

/** The `leave` criterion of the turn-end judgment (`continuationVerdict`), asked only in instinct mode. */
export const LEAVE_CRITERION =
  "Never when the question is about paying, buying, a price, sending or posting something to someone (a client, an email address, a group), deleting, cancelling or publishing, a secret, or a matter of taste: those wait for the person, so they are not this. Otherwise, instinct mode is on here and agents settle themselves what is free and can be undone: this is when it ends asking the person's leave ('want me to…?', 'shall I go ahead?', 'quer que eu faça?', 'posso seguir?') or which of two formats or ways, for the work `request` asked or a step of it that can be undone (making or changing a file, a draft, a task, a board, a search, a voice or an audio of its own), instead of doing it. Also when it asks them to connect an app, give it an access, or do a step by hand (open, download and send it a file, paste an address), while its `means` (the browser, the web, code on its computer) could get there another way. Not when `request` asked only for information, advice or the options themselves, nor when it did the work and only offers an extra step `request` didn't ask for.";

/**
 * Words of a question that always waits for the person even when a draft is mentioned: money, actually sending or
 * forwarding to someone outside, deleting, cancelling, publishing/posting live, or a secret.
 */
const HARD_GATED_ASK =
  /(r\$|us\$|€|\$\s?\d|\bcompr|\bpag|\bcobr|\bpre[çc]o|\bbuy|\bpay|\bpurchase|\bcharge|\bprice|\benvi[oaeá]|\bmand[oae]r?\s+(pra|para|ao|à|a)\b|\bsend\b|\bapag|\bexclu|\bdelet|\bremov|\bcancel|\bpublic|\bpubli[cq]|\bpost[ae]r\b|\bpublish\b|\bsenha|\bpassword|\btoken)/i;

/**
 * Words of a question that waits for the person whatever the judge says (money, a send in their name, a delete, a
 * publish), in the languages the workspaces write in: a small judge can miss its criterion's exception, and a held
 * "shall I buy it?" must never read as leave. The approval cards stay the real gate (ADR 0173); this keeps the question.
 */
const GATED_ASK =
  /(r\$|us\$|€|\$\s?\d|\bcompr|\bpag|\bcobr|\bpre[çc]o|\bbuy|\bpay|\bpurchase|\bcharge|\bprice|\benvi[oaeá]|\bmand[oae]r?\s+(pra|para|ao|à|a)\b|\bsend|\bemail|e-mail|@[\w.-]+\.\w|\bapag|\bexclu|\bdelet|\bremov|\bcancel|\bpublic|\bpubli[cq]|\bpost[ae]r?\b|\bpost\b|\bsenha|\bpassword|\btoken)/i;

/**
 * Questions asking only to draft or prepare content (e.g. "quer que eu rascunhe o e-mail?", "posso preparar um rascunho
 * do post?", "want me to draft the email?") without sending, publishing, paying or deleting.
 */
const DRAFT_ONLY_ASK =
  /\b(rascunh\w*|esbo[cç]\w*|draft\w*|(?:prepar\w*|escrev\w*|mont\w*|cri\w*|faz\w*|fa[cç]a|write|prepare|make|create)\s+(?:o\s+|um\s+|uma\s+|a\s+|the\s+)?(?:rascunho|esbo[cç]o|texto|copy|draft))\b/i;

/**
 * The words of a reply that ends asking leave or which of two ways ("quer que eu…?", "posso…?", "prefere…?", "want me
 * to…?", "shall I…?", "¿quieres que…?"), read in its last sentence.
 */
const LEAVE_WORDS =
  /\b(quer que eu|quer q eu|voc[eê] quer|vc quer|posso|prefere|preferes|devo|deseja que eu|gostaria que eu|t[aá] bom se eu|ou (voc[eê] )?prefere|want me to|shall i|should i|can i go ahead|do you want me|would you like me|which (one )?do you prefer|or would you rather|¿?quieres que|¿?puedo|¿?prefieres|¿?debo)\b/i;

/**
 * Instinct mode with no judge to ask (no Jev, no small model on the workspace's keys, or the judgment failed): the
 * turn's end is read by code alone. Its last sentence asks leave or which way (`LEAVE_WORDS`), and about nothing that
 * always waits for the person (`asksGatedAction`): `leave`; anything else is `done`, as a run with no judge always was.
 */
export function leaveByWords(reply: string): "leave" | "done" {
  const text = reply.trim();
  if (!text.endsWith("?") || asksGatedAction(text)) return "done";
  const sentences = text.split(/(?<=[.!?\n])\s+/).filter(Boolean);
  const last = sentences.slice(-2).join(" ");
  return LEAVE_WORDS.test(last) ? "leave" : "done";
}

/** Whether a reply's question is about something that always waits for the person (`GATED_ASK`), excluding draft-only questions. */
export const asksGatedAction = (reply: string): boolean => {
  const tail = reply.slice(-600);
  if (!GATED_ASK.test(tail)) return false;
  const sentences = tail.split(/(?<=[.!?\n])\s+/).filter(Boolean);
  const questionSentence = sentences.slice(-1).join(" ") || tail;
  if (DRAFT_ONLY_ASK.test(questionSentence) && !HARD_GATED_ASK.test(questionSentence)) return false;
  return true;
};
