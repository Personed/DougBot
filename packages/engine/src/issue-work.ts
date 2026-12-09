import { and, type Executor, eq, inArray, isNull, schema } from "@dougbot/db";
import type { AppLocale } from "@dougbot/i18n/locale";
import { serverText } from "@dougbot/i18n/server";

const { issues, artifacts } = schema;

/**
 * "Ask Ada to implement" works in the task's own conversation (ADR 0145). Work asked before that lives in the
 * requester's DM with the agent, as a thread whose root is a compact card (`meta.issueWork`). The agent's
 * instructions never show in the chat: they are built from the issue at run time (`issueWorkBrief`). Where the
 * issue came from a channel message, that conversation gets one discreet line (`meta.issueTaken`).
 */
export interface IssueWorkMeta {
  issueId: string;
  number: number;
  title: string;
  agentId: string;
}

/** `meta.issueWork` (the root card of an issue's work thread) or `meta.issueTaken` (the line where it came from). */
export function issueWorkOf(
  meta: Record<string, unknown> | null | undefined,
  key: "issueWork" | "issueTaken" = "issueWork",
) {
  const v = meta?.[key] as Partial<IssueWorkMeta> | undefined;
  if (!v || typeof v !== "object") return null;
  if (typeof v.issueId !== "string" || typeof v.number !== "number" || typeof v.title !== "string") return null;
  return {
    issueId: v.issueId,
    number: v.number,
    title: v.title,
    agentId: typeof v.agentId === "string" ? v.agentId : "",
  };
}

/**
 * The short line that starts an agent's work on a task ("Please implement issue #N."), in the language of the person
 * who asked: the agent reads it as the message that woke it and answers in the language it is in, and any place that
 * shows the stored text shows it so. The apps word it again by `meta.bodyCode` in each reader's language.
 */
export function issueStartLine(locale: AppLocale, number: number): string {
  return locale === "en"
    ? `Please implement issue #${number}.`
    : serverText(locale, "chat.body.issue_work_start", { number: String(number) });
}

/**
 * The addresses written in a card's description: the material the agent opens itself (a Drive folder, a shared file).
 * Up to `max`, each once, without the punctuation a sentence puts after it; one too long to be an address stays out.
 */
export function linksIn(text: string, max = 8): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/gi)) {
    const url = match[0].replace(/[.,;:!?*_]+$/, "");
    if (url && url.length <= 300) found.add(url);
    if (found.size >= max) break;
  }
  return [...found];
}

/** A name from the card on one line, for the brief: no line breaks, cut short. */
const oneLine = (text: unknown, max = 80) =>
  typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, max) : "";

/**
 * A task that stands for a post of the approval portal's board (ADR 9001 §11): where the post is, what it is, the day
 * it is for, and which tools move it. A person who puts an agent on the card wants the piece made, so an agent asked
 * to do it is told to start now from the card's own material and to say first what it starts with
 * (docs/adr/doug-0107-portal-task-starts-producing.md). The client's own words are never here: the card's tool brings
 * them as outside text.
 */
function portalPost(
  source: unknown,
  issue: { number: number; dueDate: string | null; description: string },
  asked: boolean,
) {
  const s = source as {
    type?: string;
    client?: string;
    cardId?: string;
    synced?: {
      card?: {
        stage?: string;
        item?: string;
        kind?: string;
        date?: string | null;
        files?: { id?: string; name?: string }[];
      };
    };
  };
  if (s?.type !== "portal" || !s.client || !s.cardId) return "";
  const card = s.synced?.card;
  const stage = card?.stage;
  const post = card?.item;
  // A video goes through the video review, anything else (a picture, a carousel, a story) through the design one.
  const video = card?.kind === "reel" || card?.kind === "video";
  // Named by its card, so the piece is on it while in review and saved on it once approved (doug-0162).
  const review = video
    ? `\`send_for_review\` naming this card (\`card\`: "${s.cardId}")`
    : `\`send_design_for_review\` naming this card (\`card\`: "${s.cardId}")`;
  // The card starts a piece when it is still to be made: not one the client is reading, nor one asking for a change.
  const starting = asked && (!stage || stage === "todo" || stage === "doing");
  const links = starting ? linksIn(issue.description) : [];
  // The card's own files are files of the workspace's Drive: the agent opens each with `read_artifact`.
  const files = (card?.files ?? [])
    .flatMap((f) => {
      const name = oneLine(f.name);
      const id = typeof f.id === "string" && /^[\w-]{1,64}$/.test(f.id) ? f.id : "";
      return name ? [id ? `${name} (artifact ${id})` : name] : [];
    })
    .slice(0, 8);
  const day = [
    issue.dueDate ? `Production day: ${issue.dueDate}.` : "",
    oneLine(card?.date, 40) ? `Post day: ${oneLine(card?.date, 40)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return [
    "## The post this task is",
    `This task is a post for the client "${s.client}" in Gestão de projetos, the team's board (card ${s.cardId}${stage ? `, stage: ${stage}` : ""}${card?.kind ? `, type: ${card.kind}` : ""}). ${day}`.trim(),
    starting
      ? "- Make it now. The card is the order: its description above says what each piece holds, the texts and which picture goes where, and the links in it are where the material is. Open every link yourself with your tools and download what you need. Don't ask the person for what the card already gives you and don't wait for an OK to begin; if something is truly missing, ask once, in one message, and keep working on the rest meanwhile."
      : "",
    starting
      ? '- Your first move, in the same response as your first work call, is one line to the people of the task (`say_now`, in their language) saying what you start with, as a colleague would, e.g. "Started: downloading the photos from the two links, 6 slides". Then work, and write a short progress line (`comment_issue`) at each real step.'
      : "",
    links.length ? `- Links on the card (open each one):\n${links.map((u) => `  - ${u}`).join("\n")}` : "",
    files.length ? `- Files already on the card (open each with \`read_artifact\`): ${files.join(", ")}.` : "",
    "- Read the card with `portal_board` for that client: its type, caption, files, production and post dates, and what the client last asked.",
    `- Write what you make on the card with \`portal_card\` (card "${s.cardId}": caption, \`add_files\`, \`upsert_checklist\`, description): everything for this post lives on that card.`,
    stage === "adjusting"
      ? `- The client asked for a change on this post${post ? ` (item ${post} at the portal)` : ""}. Read everything they asked with \`portal_board\` (each point they marked: a slide and a spot, or a second of the video; a voice note's words; the prints and links they attached, each one a Drive file you can open), make every change, and put the new version up yourself with \`send_new_version\`: every file of the post again, in order, and a one-line \`note\` of what changed. It goes straight to the client. Nobody of the team approves it first: don't ask and don't wait for an OK. You always deliver a new version: with the file you made it from, change that; with none, change the post's own picture or video (edit it, or make it again with the tools you have, keeping what the client didn't ask to change). Ask a person only for what no tool can give you (a photo only the client has). Once it is up, your person is told in private by the portal itself: say here, in one line, that it is up, with the link the tool answered.`
      : `- When the post is ready, send it for the team's review with ${review} and say so here. Nothing goes to the client before the team approves it in Review, and an approval only saves the piece on this card. Uploading to the client's portal is always manual: a person does it with the card's button, or asks you in the chat (then \`send_for_approval\` naming this card, with the approved files). Never upload it on your own.`,
    "- The stage and the task's status follow the card and the client's portal on their own: never set them yourself.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The task block of a run in a task's conversation (ADR 0145), or in an older work thread of a DM, read from the
 * issue now (description, criteria and their state, PRs, files), so each turn sees what the team changed since
 * the last one. The conversation itself is the thread the run reads. `asked`: the agent was asked to implement it
 * (an assignee working on it); else it was called into the task's conversation.
 */
export async function issueWorkBrief(
  db: Executor,
  orgId: string,
  issueId: string,
  /** `personal`: a personal workspace's words (ADR 0159). */
  options: { asked?: boolean; inConversation?: boolean; personal?: boolean } = {},
): Promise<string | null> {
  const asked = options.asked ?? true;
  const [issue] = await db
    .select()
    .from(issues)
    .where(and(eq(issues.id, issueId), eq(issues.orgId, orgId)));
  if (!issue) return null;
  // Files attached when it was created, on comments or linked later: the agent opens them with `read_artifact`.
  const files = issue.artifactIds.length
    ? await db
        .select({ id: artifacts.id, title: artifacts.title })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, issue.artifactIds), isNull(artifacts.deletedAt)))
    : [];
  const criteria = issue.criteria.map((c, i) => `${i + 1}. [${c.done ? "x" : " "}] ${c.text}`).join("\n");
  const prs = issue.pullRequests.map((p) => `- #${p.number} ${p.url}`).join("\n");
  const here = options.inConversation ?? true;
  return [
    asked ? `# Your task: issue #${issue.number}` : `# This conversation: task #${issue.number}`,
    asked
      ? `You were asked to implement issue #${issue.number} "${issue.title}" (status: ${issue.status}).`
      : `This is the conversation of task #${issue.number} "${issue.title}" (status: ${issue.status}). Someone called you into it: answer what they ask about the task.`,
    issue.description.trim() ? `## Description\n${issue.description.trim()}` : "",
    criteria ? `## Acceptance criteria\n${criteria}` : "",
    prs ? `## Pull requests linked\n${prs}` : "",
    portalPost(issue.source, issue, asked),
    files.length
      ? `## Files attached to the issue\n${files.map((f) => `- ${f.title} (artifact ${f.id})`).join("\n")}\nOpen each with \`read_artifact\` before you work on it: pictures and PDFs are shown to you, documents, sheets and audio come as text.`
      : "",
    [
      "## How to work on it",
      here
        ? "- This is the task's own conversation: everyone who sees the task reads it and writes here, and your replies land here. Say when you start, at each real step and when you finish, in your replies."
        : `- This conversation is private between you and the person who asked. ${options.personal ? "Everyone else who sees the task follows" : "The rest of the team follows"} the task's own conversation: post progress there with \`comment_issue\` when you start, at each real step and when you finish.`,
      asked
        ? `- Refer to the issue as #${issue.number} in your tools. Check each criterion you meet with \`update_issue\` (\`done_criteria\`), and link the pull request with \`update_issue\`. The issue's status follows your work on its own: don't set it yourself.`
        : `- Refer to the task as #${issue.number} in your tools. Change it only when someone asks you to.`,
      "- Merge, deploy and rollback follow your approvals here as anywhere else.",
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}
