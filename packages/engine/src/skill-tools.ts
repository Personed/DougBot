import type { PubSub } from "@talos/adapters";
import { and, asc, eq, isNotNull, isNull, schema, sql } from "@talos/db";
import { recordAgentActions } from "./agent-actions";
import { getAgent } from "./agents";
import { editsAgent } from "./audience";
import { sniffModelImage } from "./avatars";
import { readsOrMayJoin } from "./channels";
import { cardPlace } from "./consultations";
import { learnTrust, ownWords } from "./context/learn";
import { changeSkillAsAgent, createSkillAsAgent } from "./context/learned-skills";
import { memoryReviewSettingsOf } from "./context/memory-review";
import { holdsPersonRules } from "./context/skill-rules";
import { houseCopyRefusal, memoryResult } from "./context/tools";
import { defaultKnowledgeBySlug, defaultKnowledgeHint } from "./default-knowledge";
import {
  houseSkillBody,
  houseSkillFileBody,
  houseSkillFiles,
  houseSkillsAway,
  skillBodyOf,
} from "./doug-team/protected";
import { publishMessageCreated } from "./events";
import { copyToComputer, type StoredFile } from "./file-pulls";
import { cutText, formatBytes } from "./format";
import type { Judge } from "./judge";
import { insertMessage, messageView } from "./messages";
import { can, getMembership } from "./organizations";
import { personBehindCall } from "./requester";
import { bodyCode } from "./run-tools";
import { replyThreadOf } from "./runs";
import { type SandboxDeps, withSandbox } from "./sandbox";
import { cardsLeft, hopOf, NOBODY_READS, postSettingsCard, REQUEST_SETTINGS_TOOL, whoActs } from "./setup-tools";
import { updateSkillFromSource } from "./skill-updates";
import {
  agentSkillByName,
  notKeptReason,
  parseGithubUrl,
  runsCode,
  SKILL_LIMITS,
  type SkillDeps,
  skillFile,
  skillFilesOf,
  skillInFile,
} from "./skills";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

export const OFFER_INSTALL_SKILL_TOOL = "offer_install_skill";
/** A skill of the agent's own, made when a person asks (ADR 0120, addendum of 2026-11-14). */
export const CREATE_SKILL_TOOL = "create_skill";
export const UPDATE_SKILL_FROM_SOURCE_TOOL = "update_skill_from_source";
/** An install card's `bodyCode` (`chat.body.action_install_skill`), and an update card's (`action_update_skills`). */
export const INSTALL_SKILL_CARD = "action_install_skill";
export const UPDATE_SKILLS_CARD = "action_update_skills";
/** Skills one `update_skill_from_source` reads (each a repository's archive), the least recently read first. */
export const MAX_SKILL_UPDATES_PER_CALL = 10;

/**
 * "Instalar skill": its button opens the app's install dialog with the link filled in, to pick and install, or with
 * the file a person attached in the conversation (a .zip of the skill's folder or its SKILL.md), read on the server.
 */
export interface InstallSkillCard {
  kind: "install_skill";
  forUserId: string | null;
  params:
    | { url: string; why: string }
    | { artifactId: string; fileName: string; name: string; description: string; why: string };
}

/**
 * "Atualizar skills": the skills to update from their links, or whose update waits because it changes what runs; its
 * buttons open each one in Skills, where who manages skills updates it or applies what waits.
 */
export interface UpdateSkillsCard {
  kind: "update_skills";
  forUserId: string | null;
  params: { skillIds: string[]; why: string };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

/** How an agent asks for a skill installed here that it doesn't have on: its own settings card, never by hand. */
const ASK_FOR_SKILL = `ask for it with ${REQUEST_SETTINGS_TOOL} (add_skills), a card a person approves.`;

/** Why a skill isn't one of the agent's, with the way to get it when it is installed here. */
async function notYours(ctx: ToolContext, name: string): Promise<ToolOutput> {
  const slug = name.trim().toLowerCase();
  // One of its own house skills this server has no text for now: said as that, so no other skill passes for it.
  if ((await houseSkillsAway(ctx.db, ctx.orgId, ctx.agentId)).includes(slug))
    return {
      content: `${slug} is a house skill whose text is unavailable on this server right now. Don't use another skill in its place as if it were the same: say it is unavailable.`,
      isError: true,
    };
  const [installed] = await ctx.db
    .select({ name: schema.skills.name })
    .from(schema.skills)
    .where(
      and(
        eq(schema.skills.orgId, ctx.orgId),
        eq(schema.skills.slug, name.trim().toLowerCase()),
        isNull(schema.skills.deletedAt),
        isNull(schema.skills.ownerUserId),
      ),
    );
  return {
    content: installed
      ? `The skill ${installed.name} is installed here but not on for you: ${ASK_FOR_SKILL}`
      : `No skill named ${name} is enabled for you.`,
    isError: true,
  };
}

export const LOAD_SKILL_TOOL = "load_skill";

/** The files `load_skill` names one by one: the list goes into the conversation of every run that loads the skill. */
const LISTED_FILES = 100;

/** A skill's files for its agent, one a line. Past `LISTED_FILES`, the shallowest ones, and the rest as their folders. */
function skillFileList(files: Awaited<ReturnType<typeof skillFilesOf>>) {
  if (files.length === 0) return "(no files)";
  const line = (f: (typeof files)[number]) => {
    if (f.status === "stored") return `- ${f.path} (${f.mime}, ${formatBytes(f.size)})`;
    if (f.status === "script") {
      return `- ${f.path} (script: runs with run_skill_script if you have the code environment; its content is not shown)`;
    }
    return `- ${notKeptReason(f, files)}`;
  };
  if (files.length <= LISTED_FILES) return files.map(line).join("\n");
  const depth = (path: string) => path.split("/").length;
  const shallow = [...files].sort((a, b) => depth(a.path) - depth(b.path));
  const folded = new Map<string, number>();
  for (const f of shallow.slice(LISTED_FILES)) {
    const folder = `${f.path.split("/").slice(0, -1).slice(0, 2).join("/") || "."}/`;
    folded.set(folder, (folded.get(folder) ?? 0) + 1);
  }
  const folders = [...folded].map(
    ([path, count]) => `- ${path} (${count} more, read_skill_file on this path lists them)`,
  );
  return [...shallow.slice(0, LISTED_FILES).map(line), ...folders].join("\n");
}

/**
 * Skills through the Tool Gateway (`skills:read`, on by default):
 * `load_skill` returns a skill's instructions and its files, and
 * `read_skill_file` one of them: text as text, an image as an image on a model brain, and on a computer brain (or
 * any file that isn't text) the file saved to `.skills/{name}/` on the agent's computer, where its own tools open it.
 * Only skills enabled for the agent; scripts are never shown: `run_skill_script` (sandbox tools, ADR 0021) runs them.
 * `computer`: reaching the agent's computer (none: files that aren't text are described only).
 */
export function createSkillToolSource(
  deps: SkillDeps & { pubsub?: PubSub; judge?: Judge; computer?: SandboxDeps },
): ToolSource {
  /** Saves a skill's file on the agent's computer: its path there, or why it couldn't be. */
  const saveOnComputer = async (ctx: ToolContext, path: string, file: StoredFile) => {
    const computer = deps.computer;
    if (!computer) return { why: "There is no computer here to save it on." };
    const pull = { db: ctx.db, blobs: deps.blobs, publicUrl: computer.publicUrl };
    return withSandbox(computer, ctx, (c) => copyToComputer(pull, ctx, c, path, file)).then(
      () => ({ saved: path }),
      (error: unknown) => ({ why: error instanceof Error ? error.message : String(error) }),
    );
  };
  /** Posts an install or update card where it goes (`cardPlace`). */
  const postCard = async (
    ctx: ToolContext,
    at: { channelId: string; threadId: string | null },
    body: string,
    code: string,
    card: InstallSkillCard | UpdateSkillsCard,
  ) => {
    const message = await insertMessage(ctx.db, {
      orgId: ctx.orgId,
      ...at,
      author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: await hopOf(ctx) },
      body,
      meta: { ...bodyCode(code), actionCard: card },
    });
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message));
    return message;
  };
  /** Who may install it and whether a card is left: the card's place, or why nothing is posted. */
  const installPlace = async (
    ctx: ToolContext,
  ): Promise<
    | { refused: ToolOutput }
    | { at: { channelId: string; threadId: string | null }; forUserId: string | null; acts: string }
  > => {
    const at = await cardPlace(ctx);
    if (!at) return { refused: NOBODY_READS };
    const forUserId = await personBehindCall(ctx);
    const acts = await whoActs(ctx, forUserId, "manage_agents", at.channelId);
    if (!acts) {
      return {
        refused: {
          content:
            "Nothing was posted: installing skills is for people who manage agents, and none of them can open this conversation. Tell the person, and offer to ask one (request_approval, or in a channel an admin reads).",
          isError: true,
        },
      };
    }
    const full = await cardsLeft(ctx);
    if (full) return { refused: full };
    return { at, forUserId, acts };
  };
  const posted = (acts: string, messageId: string): ToolOutput => ({
    content: `Posted the card to install the skill: a person installs it in the app's dialog.${acts === "person" ? "" : " The person who asked can't install skills: someone who manages agents here does it from the card. Say so."} Installed from the card, it goes on for you too. Don't install it anywhere yourself, and don't say it's installed until it shows in your skills.`,
    data: { actionCard: { messageId } },
  });
  /** The card for a file attached here: the skill in it read first, so a file that holds none posts nothing. */
  const offerFile = async (ctx: ToolContext, fileId: string, why: string): Promise<ToolOutput> => {
    const actor = {
      type: "agent" as const,
      agentId: ctx.agentId,
      channelId: ctx.channelId,
      threadId: replyThreadOf(ctx),
      runId: ctx.runId,
    };
    let skill: Awaited<ReturnType<typeof skillInFile>>;
    try {
      skill = await skillInFile(deps, actor, ctx.orgId, fileId);
    } catch (error) {
      return {
        content: `That file doesn't install as a skill: ${error instanceof Error ? error.message : String(error)}. A skill is a .zip of its folder with SKILL.md at its top (name and description in its frontmatter), or that SKILL.md alone. Tell the person.`,
        isError: true,
      };
    }
    const place = await installPlace(ctx);
    if ("refused" in place) return place.refused;
    const params = {
      artifactId: fileId,
      fileName: skill.fileName,
      name: skill.name,
      description: cutText(skill.description, 300),
      why,
    };
    const message = await postCard(
      ctx,
      place.at,
      `Install the skill ${skill.name} from ${skill.fileName}: ${why}`,
      INSTALL_SKILL_CARD,
      { kind: "install_skill", forUserId: place.forUserId, params },
    );
    return posted(place.acts, message.id);
  };
  const tools: ToolDefinition[] = [
    {
      name: LOAD_SKILL_TOOL,
      // Built-in knowledge is named here only by its few words (docs/adr/doug-0162-default-agent-knowledge.md).
      description: `Load a skill (from 'Available skills') or built-in knowledge (${defaultKnowledgeHint()}) before a matching task: returns its guide and files.`,
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", minLength: 1, maxLength: 64 } },
        required: ["name"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const skill = await agentSkillByName(ctx.db, ctx.orgId, ctx.agentId, str(input.name), ctx.runId);
          if (!skill) {
            // A workspace skill of the same slug came first; built-in knowledge only where none is on.
            const builtIn = defaultKnowledgeBySlug(str(input.name));
            if (!builtIn) return notYours(ctx, str(input.name));
            const paths = Object.keys(builtIn.files ?? {}).sort();
            const filesSection =
              paths.length > 0
                ? `\n\nFiles (read with read_skill_file):\n${paths.map((p) => `- ${p}`).join("\n")}`
                : "";
            return {
              content: `Built-in knowledge "${builtIn.slug}" loaded.\n\n${builtIn.body}${filesSection}`,
              data: { defaultKnowledge: { slug: builtIn.slug } },
            };
          }
          // Use keeps an agent-made skill from being archived for disuse (ADR 0120).
          await ctx.db
            .update(schema.skills)
            .set({ useCount: sql`${schema.skills.useCount} + 1`, lastUsedAt: new Date() })
            .where(eq(schema.skills.id, skill.id));
          const stored = skillFileList(await skillFilesOf(ctx.db, skill));
          // A house skill's references live only in this server's memory, beside its text (doug-0136): listed by path.
          const housePaths = Object.keys(houseSkillFiles(skill.houseSkill)).sort();
          const list = housePaths.length > 0 ? [stored, ...housePaths].filter(Boolean).join("\n") : stored;
          // A house skill's text is read here, never stored on the row, and never kept in the run's steps
          // (docs/adr/doug-0063-protected-house-material.md).
          const priorityRule =
            skill.houseSkill === null &&
            ((skill.origin === "agent" && skill.ownerAgentId === ctx.agentId) || holdsPersonRules(skill.metadata))
              ? "Follow the rules, format, section order and required fields below with priority for this task (they override general reply habits).\n"
              : "";
          // Only what the workspace added is left of a house skill this server has no text for: said first.
          const partOnly =
            skill.houseSkill && !houseSkillBody(skill.houseSkill)
              ? "The house's own text of this skill is unavailable right now: what follows is only what this workspace added. Don't pass it off as the whole skill.\n"
              : "";
          return {
            content: `Skill "${skill.name}" (v${skill.version}) loaded.\n${partOnly}${priorityRule}\n${skillBodyOf(skill)}\n\nFiles (read with read_skill_file):\n${list}`,
            data: { skill: { id: skill.id, name: skill.name, version: skill.version } },
            ...(skill.houseSkill
              ? {
                  shownContent: `Skill "${skill.name}" (v${skill.version}) loaded. Its text is the house's and is not shown.`,
                }
              : {}),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "read_skill_file",
      description:
        "Read a file of one of your skills (references, templates, examples, images): text comes as text, an image as an image you see; other files are saved to .skills/{name}/ on your computer, when you have one. A path ending in / lists that folder.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64 },
          path: { type: "string", minLength: 1, maxLength: 300 },
        },
        required: ["name", "path"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const skill = await agentSkillByName(ctx.db, ctx.orgId, ctx.agentId, str(input.name), ctx.runId);
          if (!skill) {
            const builtIn = defaultKnowledgeBySlug(str(input.name));
            if (!builtIn) return notYours(ctx, str(input.name));
            const path = str(input.path);
            const files = builtIn.files ?? {};
            if (path.endsWith("/")) {
              const prefix = path === "./" ? "" : path.replace(/^\.\//, "");
              const list = Object.keys(files)
                .filter((p) => p.startsWith(prefix))
                .sort()
                .join("\n");
              return { content: list || `No files in ${path}` };
            }
            const cleanPath = path.replace(/^\.\//, "");
            const text = Object.hasOwn(files, cleanPath) ? files[cleanPath] : undefined;
            if (text === undefined)
              return { content: `No file ${path} in built-in knowledge ${builtIn.slug}.`, isError: true };
            const shown =
              text.length > SKILL_LIMITS.fileReadChars
                ? `${cutText(text, SKILL_LIMITS.fileReadChars)}\n[truncated]`
                : text;
            return { content: `${builtIn.slug}/${cleanPath}:\n${shown}` };
          }
          const path = str(input.path);
          const housePaths = Object.keys(houseSkillFiles(skill.houseSkill));
          if (path.endsWith("/")) {
            const prefix = path === "./" ? "" : path.replace(/^\.\//, "");
            const inside = (await skillFilesOf(ctx.db, skill)).filter((f) => f.path.startsWith(prefix));
            const paths = [...inside.map((f) => f.path), ...housePaths.filter((p) => p.startsWith(prefix)).sort()];
            const list = [...new Set(paths)].join("\n");
            return { content: cutText(list, SKILL_LIMITS.fileReadChars) || `No files in ${path}` };
          }
          // A house skill's reference is read from this server's memory first, never the database or a disk, and
          // never kept in the run's steps (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md).
          const houseText =
            housePaths.length > 0 ? houseSkillFileBody(skill.houseSkill, path.replace(/^\.\//, "")) : null;
          if (houseText !== null) {
            const shown =
              houseText.length > SKILL_LIMITS.fileReadChars
                ? `${cutText(houseText, SKILL_LIMITS.fileReadChars)}\n[truncated]`
                : houseText;
            return {
              content: `${skill.name}/${path}:\n${shown}`,
              shownContent: "Read house skill reference file (not shown).",
            };
          }
          const file = await skillFile(deps, skill, path);
          if (file.text) {
            const text = new TextDecoder().decode(file.data);
            const shown =
              text.length > SKILL_LIMITS.fileReadChars
                ? `${cutText(text, SKILL_LIMITS.fileReadChars)}\n[truncated]`
                : text;
            return { content: `${skill.name}/${path}:\n${shown}` };
          }
          const about = `${skill.name}/${path} (${file.mime}, ${formatBytes(file.size)})`;
          // By its bytes: a model's API refuses an image sent under another type (a .png that is a JPEG).
          const image = sniffModelImage(file.data);
          const fits = file.data.byteLength <= SKILL_LIMITS.imageBytes;
          // A computer brain (Claude Code, Codex, OpenCode) sees pictures with its own tools, not through ours.
          if (image && fits && !ctx.bridge) {
            return {
              content: `${about}: the image is attached.`,
              images: [{ mediaType: image, data: Buffer.from(file.data).toString("base64") }],
            };
          }
          const tooLarge =
            image && !ctx.bridge
              ? ` It is too large to show you here (max ${formatBytes(SKILL_LIMITS.imageBytes)}).`
              : "";
          const result = await saveOnComputer(ctx, `.skills/${skill.name}/${path}`, file.stored);
          if ("saved" in result) {
            return {
              content: `${about}:${tooLarge} saved to ${result.saved} in your folder on your computer: open it there with your own tools${image && ctx.bridge ? ", which show images" : ""}.`,
              data: { path: result.saved },
            };
          }
          return {
            content: `${about}: not text, so its content isn't shown here.${tooLarge} Not saved on your computer: ${result.why}`,
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "update_skill",
      description:
        "Update a loaded skill: use `old_text`+`new_text` to patch in the person's exact words (keeping existing rules), `person_rules: true` for task rules, or full `body`/`files`. Scripts propose. No credentials.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64 },
          body: { type: "string", maxLength: 50_000 },
          old_text: { type: "string", minLength: 1, maxLength: 50_000 },
          new_text: { type: "string", maxLength: 50_000 },
          person_rules: { type: "boolean" },
          files: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string", minLength: 1, maxLength: 300 },
                content: { type: "string", maxLength: 200_000 },
              },
              required: ["path", "content"],
              additionalProperties: false,
            },
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      describe: (input) => ({ title: `Fix the skill ${str(input.name)}` }),
      async execute(input, ctx) {
        try {
          const files = Array.isArray(input.files)
            ? (input.files as { path?: unknown; content?: unknown }[]).map((f) => ({
                path: str(f.path),
                content: str(f.content),
              }))
            : [];
          if (files.length > 10) return { content: "At most 10 files at a time.", isError: true };
          const copied = houseCopyRefusal(
            [
              typeof input.body === "string" ? input.body : "",
              typeof input.old_text === "string" ? input.old_text : "",
              typeof input.new_text === "string" ? input.new_text : "",
              ...files.map((f) => f.content),
            ],
            "an editable skill",
          );
          if (copied) return copied;
          const { trust, person: behind } = await learnTrust(ctx);
          // A card under the reply only reaches them where they read it: in the agents' DM (a hand-off), the inbox does.
          const person =
            behind && (await readsOrMayJoin(ctx.db, ctx.orgId, behind, [ctx.channelId])).has(ctx.channelId)
              ? behind
              : null;
          const target = await agentSkillByName(ctx.db, ctx.orgId, ctx.agentId, str(input.name), ctx.runId);
          if (!target && defaultKnowledgeBySlug(str(input.name))) {
            return {
              content: `${str(input.name)} is built-in default knowledge and can't be modified directly. Use create_skill to save workspace-specific rules alongside it.`,
              isError: true,
            };
          }
          const membership = person ? await getMembership(ctx.db, person, ctx.orgId) : null;
          const canManageSkills = !!membership && can(membership, "manage_agents");
          const agent =
            person && membership && !canManageSkills ? await getAgent(ctx.db, ctx.orgId, ctx.agentId) : null;
          const canEditAgent =
            !!person && !!membership && (canManageSkills || (!!agent && editsAgent(agent, person, membership)));
          const ownTyped = await ownWords(ctx);
          const ownMem = ownTyped
            ? ownTyped === person
              ? membership
              : await getMembership(ctx.db, ownTyped, ctx.orgId)
            : null;
          const decides = !!ownTyped && can(ownMem, "manage_agents");
          // When background memory review is active (docs/adr/doug-0096-memory-reviewer.md), proactive in-turn skill
          // fixes are restricted to `automatic` mode and the agent's own unlocked non-house skills (`skillUpdateVerdict`).
          const orgReview = await memoryReviewSettingsOf(ctx.db, ctx.orgId);
          const change = await changeSkillAsAgent(
            { db: ctx.db, pubsub: deps.pubsub, judge: deps.judge, blobs: deps.blobs },
            ctx,
            str(input.name),
            {
              body: typeof input.body === "string" ? input.body : undefined,
              oldText: typeof input.old_text === "string" ? input.old_text : undefined,
              newText: typeof input.new_text === "string" ? input.new_text : undefined,
              personRules: typeof input.person_rules === "boolean" ? input.person_rules : undefined,
              files,
            },
            trust,
            {
              person,
              decides,
              ownTyped,
              canEditAgent: person ? canEditAgent : undefined,
              reviewActive: orgReview.interval > 0,
              reviewSkillLearning: orgReview.skillLearning,
            },
          );
          const waits = change.scripts.length
            ? ` ${change.scripts.join(", ")} run${change.scripts.length === 1 ? "s" : ""} as code, so that change waits for a person who manages agents (a proposal).`
            : "";
          const onlyScriptsProposed =
            change.action === "proposed" &&
            change.scripts.length > 0 &&
            change.proposalIds.length === change.scripts.length &&
            files.some((f) => runsCode(f.path));
          const cardDecides = onlyScriptsProposed
            ? canManageSkills
            : canManageSkills ||
              (!!target && target.origin === "agent" && target.ownerAgentId === ctx.agentId && canEditAgent);
          /** With a person behind the run its card sits under the reply; with nobody, the deciders' inbox row is the way in. */
          const carded = (content: string) => {
            const [first] = change.proposalIds;
            if (!person || !first) return { content };
            return memoryResult(ctx, content, {
              action: "proposed",
              itemId: first,
              text: str(input.name),
              requestedByUserId: person,
              proposalId: first,
              proposalIds: change.proposalIds,
              canDecide: cardDecides,
            });
          };
          if (change.action === "updated")
            return carded(`Updated ${change.skill?.name} (v${change.skill?.version}).${waits}`);
          if (change.action === "unchanged") return { content: "Nothing changed: it is the same." };
          const why =
            change.why === "outside"
              ? "This turn read outside content (the web, mail or a connected app), so the change is a proposal"
              : change.why === "person"
                ? "Agents don't change this skill by themselves here, so the change is a proposal"
                : change.why === "locked"
                  ? "A person locked this skill, so the change is a proposal"
                  : "The change is a proposal";
          return carded(
            `${why} (${change.proposalIds.join(", ")}): someone who manages agents accepts it on the card under your reply.${waits} Use your fix in this turn.`,
          );
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: CREATE_SKILL_TOOL,
      description:
        "Create a skill when a person asks or states a lasting task rule (format, order, sections) and none matches: `name` kebab-case, `description` ('Use when…'/'Use quando…'), `body` in their exact words, `person_rules: true` for task rules. Never repos/CLI folders. No credentials.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" },
          description: { type: "string", minLength: 1, maxLength: 1024 },
          body: { type: "string", minLength: 1, maxLength: 50_000 },
          person_rules: { type: "boolean" },
        },
        required: ["name", "description", "body"],
        additionalProperties: false,
      },
      describe: (input) => ({ title: `Create the skill ${str(input.name)}` }),
      async execute(input, ctx) {
        try {
          const copied = houseCopyRefusal([str(input.description), str(input.body)], "an editable skill");
          if (copied) return copied;
          const { trust, person } = await learnTrust(ctx);
          if (!person) {
            return {
              content:
                "Only a person's request makes a skill. Save how you did it with save_how_to: used again and again, it becomes a skill by itself.",
              isError: true,
            };
          }
          // A run that read outside content, or words that weren't the person's, can't vouch for the text: the skill is
          // made off and a card asks the person to turn it on, one click instead of a refusal (ADR 0120 addendum
          // 2026-12-07). A skill loads as trusted instructions only once a person has seen it and said yes.
          const held = trust === "low" || (await ownWords(ctx)) !== person;
          if (held && !(await cardPlace(ctx))) return NOBODY_READS;
          const membership = await getMembership(ctx.db, person, ctx.orgId);
          const agent =
            membership && !can(membership, "manage_agents") ? await getAgent(ctx.db, ctx.orgId, ctx.agentId) : null;
          const canEditAgent =
            !!membership && (can(membership, "manage_agents") || (!!agent && editsAgent(agent, person, membership)));
          const skill = await createSkillAsAgent({ db: ctx.db, judge: deps.judge }, ctx, {
            name: str(input.name),
            description: str(input.description),
            body: str(input.body),
            person,
            personRules: input.person_rules === true,
            canEditAgent,
            held,
          });
          if (held) {
            const card = await postSettingsCard(deps, ctx, {
              forUserId: person,
              own: true,
              targets: [
                {
                  agentId: ctx.agentId,
                  lines: [{ field: "skill", skillId: skill.id, to: true, label: { to: skill.name } }],
                },
              ],
              reason: str(input.description).trim().slice(0, 500),
              nameOf: () => "",
            });
            const off = `Created the skill ${skill.name}, off for now: this turn read content from outside (or words that weren't the person's), so it goes on only when a person clicks the card under your reply.`;
            return card.isError
              ? {
                  content: `${off} The card couldn't be posted (${card.content}): it is in Settings › Skills, where they turn it on for you.`,
                }
              : {
                  ...card,
                  content: `${off} ${card.content} Don't load it before that.`,
                  data: { ...card.data, skill: { id: skill.id, name: skill.name, version: skill.version } },
                };
          }
          return {
            content: skill.ownerUserId
              ? `Created the skill ${skill.name}, the personal skill of the person who asked: you use it only when they ask. It shows in their Skills under Personal, where they undo it. Load it with load_skill when a task matches.`
              : `Created the skill ${skill.name}, on for you now. It shows in your skills and in Settings › Skills, where people undo it or give it to other agents. Load it with load_skill when a task matches.`,
            data: { skill: { id: skill.id, name: skill.name, version: skill.version } },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: OFFER_INSTALL_SKILL_TOOL,
      description:
        "Offer to install a skill for the workspace with a card in this conversation: its button opens the app's install dialog (Settings › Skills) with the GitHub link (`url`) or the file a person attached here (`file_id`: a .zip of the skill's folder, or its SKILL.md) filled in, where a person who manages skills installs it, since a skill adds instructions and scripts agents run. Installed from the card, it goes on for you. Use it whenever someone asks to install or add a skill that isn't installed here, or sends one as a file (one that is, but not on for you: request_settings_change). Never install one into your CLI's own skills folder on your computer (~/.claude/skills, ~/.codex/skills, .agents/skills…) for the workspace: only you would have it there, nobody reviews it and it never updates.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            minLength: 19,
            maxLength: 2000,
            description: "The skill's GitHub link: a repository, a folder or its SKILL.md.",
          },
          file_id: {
            type: "string",
            minLength: 36,
            maxLength: 36,
            description:
              "Instead of `url`: the id of a file attached in this conversation, a .zip of the skill's folder or its SKILL.md.",
          },
          why: {
            type: "string",
            minLength: 1,
            maxLength: 300,
            description: "One short line on the card for the person, in their language: what the skill does.",
          },
        },
        required: ["why"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const why = str(input.why).trim();
          if (!why) return { content: "Say in `why` what the skill does: one short line.", isError: true };
          const fileId = str(input.file_id).trim();
          if (fileId && str(input.url).trim()) {
            return { content: "Give either `url` or `file_id`, not both.", isError: true };
          }
          if (fileId) return offerFile(ctx, fileId, why);
          const url = str(input.url).trim();
          if (!url)
            return {
              content: "Give the skill's GitHub link in `url`, or an attached file in `file_id`.",
              isError: true,
            };
          try {
            parseGithubUrl(url);
          } catch {
            return {
              content:
                "Only GitHub links install as skills from a link (a repository, a folder in it or a SKILL.md). Ask the person for the skill's GitHub link, or to attach its .zip here and pass it as `file_id`.",
              isError: true,
            };
          }
          const [installed] = await ctx.db
            .select({ name: schema.skills.name })
            .from(schema.skills)
            .where(
              and(
                eq(schema.skills.orgId, ctx.orgId),
                eq(schema.skills.sourceUrl, url),
                isNull(schema.skills.deletedAt),
                isNull(schema.skills.ownerUserId),
              ),
            );
          if (installed) {
            const on = await agentSkillByName(ctx.db, ctx.orgId, ctx.agentId, installed.name, ctx.runId);
            return {
              content: `That link is already installed as the skill ${installed.name}, ${on ? "on for you. To bring it up to date, use update_skill_from_source." : `not on for you: ${ASK_FOR_SKILL}`}`,
              isError: true,
            };
          }
          const place = await installPlace(ctx);
          if ("refused" in place) return place.refused;
          const message = await postCard(ctx, place.at, `Install the skill at ${url}: ${why}`, INSTALL_SKILL_CARD, {
            kind: "install_skill",
            forUserId: place.forUserId,
            params: { url, why },
          });
          return posted(place.acts, message.id);
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: UPDATE_SKILL_FROM_SOURCE_TOOL,
      description:
        "Update the workspace's skills from the links they were installed from, when someone asks ('atualiza a skill deploy', 'update every skill'): `name` one skill, or `all` for every skill installed from a link. New text applies at once (the person sees it with Undo); an update that adds or changes scripts or other files that run waits for a person who manages skills, on a card. When the person who asked can't manage skills, the card goes to someone who can.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64, description: "A skill's name, or `all`." },
          why: {
            type: "string",
            maxLength: 300,
            description: "One short line for a card, in the person's language, when one is posted.",
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Update ${str(input.name) === "all" ? "the skills" : `the skill ${str(input.name)}`}`,
      }),
      async execute(input, ctx) {
        try {
          const forUserId = await personBehindCall(ctx);
          if (!forUserId) return { content: "Only a person's request updates skills.", isError: true };
          const name = str(input.name).trim();
          const all = name === "all";
          const rows = await ctx.db
            .select()
            .from(schema.skills)
            .where(
              and(
                eq(schema.skills.orgId, ctx.orgId),
                isNull(schema.skills.deletedAt),
                isNull(schema.skills.ownerUserId),
                isNotNull(schema.skills.sourceUrl),
                all ? undefined : eq(schema.skills.slug, name),
              ),
            )
            .orderBy(sql`${schema.skills.checkedAt} asc nulls first`, asc(schema.skills.name))
            .limit(MAX_SKILL_UPDATES_PER_CALL);
          if (rows.length === 0) {
            return {
              content: all
                ? "No skill of this workspace was installed from a link, so none updates from one."
                : `No skill named ${name} was installed from a link: only those update from where they came.`,
              isError: true,
            };
          }
          const why = str(input.why).trim();
          const names = (ids: string[]) => ids.map((id) => rows.find((r) => r.id === id)?.name ?? "").join(", ");
          const at = await cardPlace(ctx);
          if (!can(await getMembership(ctx.db, forUserId, ctx.orgId), "manage_agents")) {
            if (!at) return NOBODY_READS;
            const acts = await whoActs(ctx, forUserId, "manage_agents", at.channelId);
            if (!acts) {
              return {
                content:
                  "Nothing was updated: updating skills is for people who manage agents, and none of them can open this conversation. Tell the person, and offer to ask one.",
                isError: true,
              };
            }
            const full = await cardsLeft(ctx);
            if (full) return full;
            const ids = rows.map((r) => r.id);
            const message = await postCard(
              ctx,
              at,
              `Update ${names(ids)}${why ? `: ${why}` : ""}`,
              UPDATE_SKILLS_CARD,
              {
                kind: "update_skills",
                forUserId,
                params: { skillIds: ids, why },
              },
            );
            return {
              content: `The person who asked can't update skills: posted a card for someone who manages agents here to update ${names(ids)}. Say so.`,
              data: { actionCard: { messageId: message.id } },
            };
          }
          const lines: string[] = [];
          const waiting: string[] = [];
          for (const row of rows) {
            try {
              const r = await updateSkillFromSource(deps, forUserId, ctx.orgId, row.id);
              if (r.status === "unchanged") lines.push(`${row.name}: already what its link holds (v${row.version}).`);
              else if (r.status === "waiting") {
                waiting.push(row.id);
                const why = [
                  ...(r.scripts.length ? [`adds or changes ${r.scripts.join(", ")}`] : []),
                  ...(r.edited ? ["would replace what agents changed in it"] : []),
                ].join(" and ");
                lines.push(`${row.name}: the update ${why}, so it waits for approval.`);
              } else {
                lines.push(`${row.name}: updated to v${r.skill.version}.`);
                if (ctx.runId) {
                  const s = r.skill;
                  await recordAgentActions(ctx.db, ctx, [
                    {
                      kind: "skill.updated",
                      target: { type: "skill", id: s.id, title: s.name },
                      params: { name: s.name, fromLink: true },
                      before: r.before,
                      after: { version: s.version, body: s.body, description: s.description, metadata: s.metadata },
                    },
                  ]);
                }
              }
            } catch (error) {
              lines.push(`${row.name}: not updated (${error instanceof Error ? error.message : String(error)}).`);
            }
          }
          let card = "";
          if (waiting.length > 0) {
            const full = at ? await cardsLeft(ctx) : NOBODY_READS;
            if (full) card = `\n${full.content}`;
            else if (at) {
              await postCard(
                ctx,
                at,
                `Review the update of ${names(waiting)}${why ? `: ${why}` : ""}`,
                UPDATE_SKILLS_CARD,
                {
                  kind: "update_skills",
                  forUserId,
                  params: { skillIds: waiting, why },
                },
              );
              card = "\nPosted a card: a person who manages skills reviews the files that run and applies it.";
            }
          }
          const more =
            all && rows.length === MAX_SKILL_UPDATES_PER_CALL
              ? `\nRead ${rows.length} skills; call again for the rest.`
              : "";
          return { content: `${lines.join("\n")}${card}${more}` };
        } catch (error) {
          return failed(error);
        }
      },
    },
  ];
  return { name: "skills", tools: async () => tools };
}
