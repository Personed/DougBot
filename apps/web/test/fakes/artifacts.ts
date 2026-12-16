/**
 * Test fake — artifacts (documents, tables, diffs, diagrams, HTML pages).
 * Mirrors these endpoints (shapes in `api/types.ts`):
 * - `GET    /api/app/organizations/{orgId}/artifacts?q&kind&channelId&authorType&authorId` → Artifact[] (newest update first)
 * - `GET    …/artifacts/{id}?version=` → ArtifactDetail (content of that version)
 * - `GET    …/artifacts/{id}/versions` → ArtifactVersion[] (newest first)
 * - `GET    …/artifacts/{id}/download?version=` → `{ url, expiresAt }` (signed URL)
 * - `POST   …/artifacts` `{ title, channelId?, content }`, `PATCH …/artifacts/{id}` `{ content, note?, baseVersion }` (409 when stale), `DELETE …/artifacts/{id}`
 * - channel events `artifact.created` / `artifact.updated` `{ artifact }`, and `meta.artifacts: [{ id, version }]` on agent messages.
 * Seeded in development only; lost on reload.
 */
import type {
  ApiClient,
  Artifact,
  ArtifactAudience,
  ArtifactAuthor,
  ArtifactContent,
  ArtifactDetail,
  ArtifactFilters,
  ArtifactKind,
  ArtifactVersion,
  BlockPipelineAction,
  BlockPipelineAgentOption,
  BlockPipelineClientOption,
  BlockPipelineExecuteInput,
  BlockPipelineFileOption,
  BlockPipelineLinkedCard,
  BlockPipelineListOption,
  BlockPipelinePlan,
  BlockState,
  DriveFolder,
} from "@talos/client";
import { ApiError } from "@talos/client";
import {
  type BlockSpec,
  buildPipelineSteps,
  classifyContentBlock,
  compileBlockForPortalCard,
  type PersistedPipelineExecution,
  type PersistedPipelineState,
  PIPELINE_STATE,
  parseBlockSpec,
  pipelineWords,
  readPipelineState,
} from "@talos/ui/blocks/spec";
import { clone, type MockContext, MockNotFoundError, minutesAgo, mockId, perOrg } from "./context";

interface Stored {
  meta: Omit<Artifact, "canEdit" | "untrusted" | "audience">;
  /** `bytes`: an uploaded file's version. */
  versions: (ArtifactVersion & { content: ArtifactContent; bytes?: Blob })[];
  /** In the trash since then (30 days to restore). */
  deletedAt?: string;
  /** Deleted for good: gone from the trash too. */
  purged?: boolean;
}

class MockConflictError extends Error {
  readonly status = 409;
  readonly code = "stale_version";
}

const openPoll = (id: string) => ({
  id,
  closesAt: new Date(Date.now() + 3_600_000).toISOString(),
  closedAt: null,
  people: 1,
  votes: [],
});

/**
 * What the fake server knows around a content block's next step (docs/adr/doug-0152-jev-content-pipeline.md): Gestão
 * on or off, the person's right to assign work, the clients and their weeks, the producers, the cards and files.
 * Tests change it with `configureMockPipeline` and put it back with `resetMockPipeline`.
 */
export interface MockPipelineSetup {
  portalEnabled: boolean;
  canAssignWork: boolean;
  clients: BlockPipelineClientOption[];
  listsByClient: Record<string, BlockPipelineListOption[]>;
  /** The producers; absent: the workspace's agents. */
  agents: BlockPipelineAgentOption[] | null;
  /** The producer the plan suggests; absent: the first one. */
  suggestedAgentId: string | null;
  existingCards: BlockPipelineLinkedCard[];
  attachableFiles: BlockPipelineFileOption[];
  /** The card the block is already tied to (an art review after production). */
  linkedCard: BlockPipelineLinkedCard | null;
  source: "jev" | "llm" | "rules";
  /** The next reads of the plan (and approvals) that fail before one answers. */
  failures: number;
  /** The task number a card made with a producer gets. */
  taskNumber: number;
}

const pipelineDefaults = (): MockPipelineSetup => ({
  portalEnabled: false,
  canAssignWork: true,
  clients: [],
  listsByClient: {},
  agents: null,
  suggestedAgentId: null,
  existingCards: [],
  attachableFiles: [],
  linkedCard: null,
  source: "jev",
  failures: 0,
  taskNumber: 42,
});

let pipelineSetup = pipelineDefaults();

export function configureMockPipeline(next: Partial<MockPipelineSetup>) {
  pipelineSetup = { ...pipelineDefaults(), ...next };
}

export function resetMockPipeline() {
  pipelineSetup = pipelineDefaults();
}

const editable = (kind: Artifact["kind"]) => kind === "document" || kind === "table" || kind === "file";

export function serializeContent(content: ArtifactContent): { text: string; type: string } {
  switch (content.kind) {
    case "document":
      return { text: content.markdown, type: "text/markdown" };
    case "table": {
      const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
      return { text: [content.columns, ...content.rows].map((r) => r.map(q).join(",")).join("\n"), type: "text/csv" };
    }
    case "diff":
      return {
        text: content.files.map((f) => `--- a/${f.path}\n+++ b/${f.path}\n${f.patch}`).join("\n"),
        type: "text/x-diff",
      };
    case "diagram":
      return { text: content.mermaid, type: "text/plain" };
    case "html":
      return { text: content.html, type: "text/html" };
    case "file":
      return { text: content.text ?? "", type: content.contentType };
    case "block":
      return content.spec
        ? { text: JSON.stringify(content.spec, null, 2), type: "application/json" }
        : { text: content.html ?? "", type: "text/html" };
    case "poll":
      return { text: content.question, type: "text/plain" };
    case "choices":
      return { text: content.questions.map((q) => q.question).join("\n"), type: "text/plain" };
    // A live file's content is its card's preview (ADR 0196 §7); the server exports the document itself.
    case "spreadsheet":
    case "slides":
    case "canvas":
      return { text: JSON.stringify(content.preview), type: "application/json" };
  }
}

/** Like the server: the type from the name, else what the browser said, else octet-stream. */
const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
};
const typeOf = (name: string, sent: string) =>
  TYPES[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ""] ?? (sent || "application/octet-stream");

/** A `file` content from an upload (small text files carry their text). */
async function fileContent(file: File): Promise<ArtifactContent> {
  const contentType = typeOf(file.name, file.type);
  const isText = contentType.startsWith("text/") || contentType === "application/json";
  const text = isText && file.size <= 40_000 ? await file.text() : undefined;
  return {
    kind: "file",
    name: file.name,
    contentType,
    size: file.size,
    sha256: "0".repeat(64),
    ...(text !== undefined ? { text } : {}),
  };
}

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const tooLarge = () => new ApiError(413, "artifact.file_too_large", "The file is too large (max 50 MB)");

export function createMockArtifacts(
  ctx: MockContext,
  record: (method: string, ...args: unknown[]) => void = () => {},
  /** Files whose name contains this fail to upload (the server's own refusal, said in `brand.failed`). */
  uploadFails?: () => string | undefined,
): ApiClient["artifacts"] {
  /** The Drive's folders (docs/adr/doug-0036-drive-folders.md), per org. */
  const folderStore = new Map<string, DriveFolder[]>();
  const foldersOf = (orgId: string) => {
    const list = folderStore.get(orgId) ?? [];
    folderStore.set(orgId, list);
    return list;
  };
  const under = (orgId: string, id: string) => {
    const out = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const f of foldersOf(orgId))
        if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
          out.add(f.id);
          grew = true;
        }
    }
    return out;
  };
  const inFolder = (orgId: string, s: Stored, folder: ArtifactFilters["folder"]) => {
    if (!folder) return true;
    const at = s.meta.folderId ?? null;
    if (folder.id === null) return folder.deep || at === null;
    return folder.deep ? at !== null && under(orgId, folder.id).has(at) : at === folder.id;
  };
  const store = perOrg(async (orgId) => {
    const list: Stored[] = [];
    if (!ctx.seed) return list;
    const [agents, channels] = await Promise.all([ctx.lookup.agents(orgId), ctx.lookup.channels(orgId)]);
    const me = await ctx.lookup.me();
    const agent = (i: number): ArtifactAuthor => ({
      type: "agent",
      id: agents[i % Math.max(agents.length, 1)]?.id ?? "agent",
    });
    const person: ArtifactAuthor = { type: "person", id: me?.user.id ?? "me" };
    const channel = channels[0]?.id ?? null;
    const now = ctx.now();
    for (const seed of seeds()) {
      const by = seed.byPerson ? person : agent(seed.agent);
      const versions = seed.versions.map((content, i) => ({
        version: i + 1,
        author: i === 0 ? agent(seed.agent) : by,
        note: seed.notes[i] ?? null,
        createdAt: minutesAgo(now, seed.age - i * 30),
        content,
      }));
      const last = versions[versions.length - 1] as Stored["versions"][number];
      list.push({
        meta: {
          id: mockId("art"),
          kind: last.content.kind,
          title: seed.title,
          version: last.version,
          channelId: channel,
          threadId: null,
          createdBy: agent(seed.agent),
          updatedBy: last.author,
          createdAt: (versions[0] as Stored["versions"][number]).createdAt,
          updatedAt: last.createdAt,
        },
        versions,
      });
    }
    return list;
  });
  /** Like the server: the DM's other participant, the channel's name and privacy, else the whole workspace. */
  const audienceOf = async (orgId: string, channelId: string | null): Promise<ArtifactAudience> => {
    if (!channelId) return { kind: "workspace" };
    const dm = (await ctx.lookup.dms?.(orgId))?.find((d) => d.channelId === channelId);
    if (dm) return { kind: "dm", with: { type: dm.with.type, id: dm.with.id } };
    const c = (await ctx.lookup.channels(orgId)).find((x) => x.id === channelId);
    return c ? { kind: "channel", name: c.name, private: c.visibility !== "public" } : { kind: "workspace" };
  };
  const find = async (orgId: string, id: string) => {
    const s = (await store(orgId)).find((a) => a.meta.id === id);
    if (!s) throw new MockNotFoundError("Arquivo não encontrado.");
    return s;
  };
  const view = async (orgId: string, s: Stored): Promise<Artifact> => {
    const audience = await audienceOf(orgId, s.meta.channelId);
    // A file of the Drive itself lives with its maker, made shared with everyone (ADR 0157, amendment 2026-11-17).
    const drive = audience.kind === "workspace";
    const viewer = await me();
    const mine = s.meta.createdBy.type === "person" && s.meta.createdBy.id === viewer.id;
    return {
      canDelete: true,
      sharing: { mode: drive ? "everyone" : "conversation", userIds: [], roleIds: [] },
      ...clone(s.meta),
      canEdit: editable(s.meta.kind),
      untrusted: s.meta.kind === "html" || s.meta.kind === "file",
      audience,
      // As the server: whoever reads it where it lives may share what not everyone sees (the fake's viewer is there);
      // a Drive file, its maker (administrators too, which the fake's viewer isn't).
      canShare:
        s.meta.inDrive !== false &&
        (drive ? mine : audience.kind === "dm" || (audience.kind === "channel" && audience.private)),
    };
  };
  const detail = async (orgId: string, s: Stored, version?: number): Promise<ArtifactDetail> => {
    const v = s.versions.find((x) => x.version === (version ?? s.meta.version));
    if (!v) throw new MockNotFoundError("Versão não encontrada.");
    const content = clone(v.content);
    // As the server's `keepsVersions` (ADR 0019): a picture, a clip or a recording keeps no versions.
    const versioned =
      content.kind !== "file" || s.meta.version > 1 || !/^(image|video|audio)\//i.test(content.contentType);
    return { ...(await view(orgId, s)), shownVersion: v.version, content, versioned };
  };
  const me = async (): Promise<ArtifactAuthor> => ({ type: "person", id: (await ctx.lookup.me())?.user.id ?? "me" });
  /** Like the server's `listArtifacts`: the Drive's filters (`kinds` too unless `allKinds`), in its order. */
  const listed = async (orgId: string, filters: ArtifactFilters, allKinds = false) => {
    const q = filters.q?.trim().toLowerCase();
    const same = (a: ArtifactAuthor, b: ArtifactAuthor | undefined) => a.type === b?.type && a.id === b.id;
    const shown = (await store(orgId))
      .filter((s) => !s.deletedAt)
      .filter((s) => allKinds || !filters.kind || s.meta.kind === filters.kind)
      .filter((s) => allKinds || !filters.kinds?.length || filters.kinds.includes(s.meta.kind))
      .filter((s) => !filters.channelId || s.meta.channelId === filters.channelId)
      .filter((s) => inFolder(orgId, s, filters.folder))
      .filter((s) => !filters.channelIds?.length || filters.channelIds.includes(s.meta.channelId ?? ""))
      .filter((s) => !filters.author || s.versions.some((v) => same(v.author, filters.author)))
      .filter(
        (s) =>
          !filters.authors?.length ||
          filters.authors.some((a) => same(a, s.meta.createdBy) || same(a, s.meta.updatedBy)),
      )
      .filter((s) => !filters.who || s.meta.createdBy.type === (filters.who === "agents" ? "agent" : "person"))
      .filter((s) => !q || s.meta.title.toLowerCase().includes(q));
    const order = ["document", "table", "diff", "diagram", "html", "file"];
    const newest = (a: Artifact, b: Artifact) => b.updatedAt.localeCompare(a.updatedAt);
    return (await Promise.all(shown.map((s) => view(orgId, s)))).sort(
      filters.sort === "name"
        ? (a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || newest(a, b)
        : filters.sort === "kind"
          ? (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || newest(a, b)
          : newest,
    );
  };
  /** The server's page size. */
  const PAGE = 100;

  /** Each block's shared state the fake keeps (`blockState`, `setBlockState`, the pipeline's `_pipeline`). */
  const blockStore = new Map<string, { state: Record<string, unknown>; rev: number }>();
  const blockOf = (id: string, version: number) => {
    const key = `${id}@${version}`;
    let b = blockStore.get(key);
    if (!b) {
      b = { state: {}, rev: 0 };
      blockStore.set(key, b);
    }
    return b;
  };
  /** The cards the fake made for a block, by id. */
  const madeCards = new Map<string, BlockPipelineLinkedCard>();

  const blockSpecOf = async (orgId: string, id: string, version: number) => {
    const s = await find(orgId, id);
    const v = s.versions.find((x) => x.version === version) ?? s.versions[s.versions.length - 1];
    const content = v?.content;
    if (content?.kind !== "block" || !content.spec) throw new ApiError(400, "pipeline.not_applicable", "Not a block");
    return { spec: parseBlockSpec(content.spec) as BlockSpec, title: s.meta.title };
  };
  /** The block as the (possibly test-replaced) `blockState` reads it, with the pipeline the fake keeps beside it. */
  const sharedBlock = async (orgId: string, id: string, version: number): Promise<BlockState> => {
    const read = await self.blockState(orgId, id, version);
    const pipe = blockOf(id, version).state[PIPELINE_STATE];
    return pipe ? { ...read, state: { ...read.state, [PIPELINE_STATE]: pipe } } : read;
  };
  const writePipeline = async (
    orgId: string,
    id: string,
    version: number,
    change: (current: PersistedPipelineState | null) => PersistedPipelineState,
  ): Promise<BlockState> => {
    const before = await sharedBlock(orgId, id, version);
    const next = change(readPipelineState(before.state));
    const b = blockOf(id, version);
    b.state = { ...b.state, [PIPELINE_STATE]: next };
    b.rev = Math.max(b.rev, before.rev) + 1;
    return { ...before, state: { ...before.state, [PIPELINE_STATE]: next }, rev: b.rev };
  };
  const failing = () => {
    if (pipelineSetup.failures <= 0) return;
    pipelineSetup.failures -= 1;
    throw new ApiError(503, "pipeline.unavailable", "The next step is unavailable");
  };

  const planFor = async (orgId: string, id: string, version: number): Promise<BlockPipelinePlan> => {
    const setup = pipelineSetup;
    const { spec, title } = await blockSpecOf(orgId, id, version);
    const block = await sharedBlock(orgId, id, version);
    const persisted = readPipelineState(block.state);
    const classified = classifyContentBlock(spec, title);
    const compiled = compileBlockForPortalCard(spec, block.state, title, "pt-BR");
    const w = pipelineWords("pt-BR");
    const agents =
      setup.agents ??
      (await ctx.lookup.agents(orgId)).map((a) => ({
        id: a.id,
        name: a.name,
        handle: a.handle,
        role: a.role,
        line: a.role,
        houseTemplate: null,
        look: null,
      }));
    const suggested = agents.find((a) => a.id === setup.suggestedAgentId) ?? agents[0] ?? null;
    const usable = setup.portalEnabled && setup.canAssignWork && setup.clients.length > 0;
    const client = setup.clients[0] ?? null;
    const lists = client ? (setup.listsByClient[client.client] ?? []) : [];
    const list = lists.find((l) => l.isCurrentWeek) ?? lists[0] ?? null;
    const linkedCard = (persisted?.cardId ? madeCards.get(persisted.cardId) : undefined) ?? setup.linkedCard ?? null;
    const stage = persisted?.stage ?? classified.initialStage;
    const approved = !!persisted?.approvedAt;
    let action: BlockPipelineAction;
    if (classified.contentKind === "schedule" && usable) action = "batch_schedule_cards";
    else if (stage === "review" && linkedCard && setup.attachableFiles.length > 0 && usable) action = "attach_to_card";
    else if (linkedCard && linkedCard.filesCount > 0 && !persisted?.postId && usable) action = "send_to_client_portal";
    else if (linkedCard && persisted?.cardId) action = "none";
    else if (usable) action = suggested ? "handoff_and_card" : "create_card_only";
    else action = suggested ? "handoff_agent_only" : "none";
    const named = action === "handoff_and_card" || action === "handoff_agent_only";
    const say = (a: BlockPipelineAction, name: string | null) =>
      (w.actions[a] as (n?: string | number | null) => string)(name);
    return {
      artifactId: id,
      version,
      applicable: classified.applicable,
      contentKind: classified.contentKind,
      stage,
      approved,
      approvedAt: persisted?.approvedAt ?? null,
      approvedByName: persisted?.approvedByName ?? null,
      portalEnabled: setup.portalEnabled,
      canAssignWork: setup.canAssignWork,
      steps: buildPipelineSteps(
        classified.contentKind,
        classified.initialStage,
        approved,
        "pt-BR",
        named ? suggested?.name : null,
        persisted,
      ),
      recommendation: {
        action,
        agentId: named ? (suggested?.id ?? null) : null,
        agentName: named ? (suggested?.name ?? null) : null,
        agentHandle: named ? (suggested?.handle ?? null) : null,
        client: usable ? (linkedCard?.client ?? client?.client ?? null) : null,
        clientName: usable ? (client?.name ?? null) : null,
        listId: usable ? (list?.id ?? null) : null,
        listName: usable ? (list?.name ?? null) : null,
        cardId: action === "attach_to_card" || action === "send_to_client_portal" ? (linkedCard?.id ?? null) : null,
        headline: say(action, action === "batch_schedule_cards" ? null : (suggested?.name ?? null)),
        reason: compiled.summary,
        ctaLabel: say(action, null),
        secondaryAction: action === "handoff_and_card" ? "create_card_only" : null,
        secondaryLabel: action === "handoff_and_card" ? w.actions.create_card_only() : null,
        source: setup.source,
        confidence: 0.86,
        latencyMs: 120,
      },
      cardPreview: {
        title: compiled.title,
        type: classified.portalType,
        caption: compiled.caption,
        descriptionPreview: compiled.description.slice(0, 280),
        slidesCount: compiled.slidesCount,
        scenesCount: compiled.scenesCount,
        hasArtNotes: compiled.hasArtNotes,
      },
      linkedCard,
      options: {
        agents,
        clients: setup.clients,
        listsByClient: setup.listsByClient,
        existingCards: linkedCard
          ? [linkedCard, ...setup.existingCards.filter((c) => c.id !== linkedCard.id)]
          : setup.existingCards,
        attachableFiles: setup.attachableFiles,
      },
      persisted,
    };
  };

  const executeFor = async (
    orgId: string,
    input: BlockPipelineExecuteInput,
  ): Promise<Omit<PersistedPipelineExecution, "id" | "at" | "by" | "action" | "clientRequestId">> => {
    const setup = pipelineSetup;
    const portal = input.action !== "handoff_agent_only";
    if (portal && (!setup.portalEnabled || !setup.canAssignWork))
      throw new ApiError(403, "portal.off", "Gestão is not available here");
    const agents = setup.agents ?? [];
    const agent = input.agentId
      ? (agents.find((a) => a.id === input.agentId) ??
        (await ctx.lookup.agents(orgId)).find((a) => a.id === input.agentId) ??
        null)
      : null;
    const lists = input.client ? (setup.listsByClient[input.client] ?? []) : [];
    const list = input.listId ? lists.find((l) => l.id === input.listId) : undefined;
    const listName = input.newListName ?? list?.name ?? null;
    switch (input.action) {
      case "handoff_and_card":
      case "create_card_only": {
        const cardId = mockId("card");
        const taskNumber = agent ? setup.taskNumber : null;
        const card: BlockPipelineLinkedCard = {
          id: cardId,
          client: input.client ?? "",
          title: input.title ?? "",
          type: "carousel",
          state: agent ? "doing" : "todo",
          listId: input.listId ?? null,
          listName,
          produceOn: input.produceOn ?? null,
          date: input.postDate ?? null,
          taskId: agent ? mockId("task") : null,
          taskNumber,
          memberIds: [],
          filesCount: 0,
          itemId: null,
        };
        madeCards.set(cardId, card);
        return {
          cardId,
          client: card.client,
          listId: card.listId,
          listName,
          taskId: card.taskId,
          taskNumber,
          agentId: agent?.id ?? null,
          agentName: agent?.name ?? null,
        };
      }
      case "attach_to_card": {
        const card = (input.cardId ? madeCards.get(input.cardId) : undefined) ?? setup.linkedCard;
        if (!card || card.id !== input.cardId) throw new MockNotFoundError("Card não encontrado.");
        const files = input.artifactIds?.length ?? 0;
        const next = { ...card, filesCount: card.filesCount + files };
        madeCards.set(card.id, next);
        return {
          cardId: card.id,
          client: card.client,
          filesCount: files,
          postId: input.sendToClient ? mockId("post") : null,
        };
      }
      case "send_to_client_portal":
        return { cardId: input.cardId ?? null, postId: mockId("post") };
      case "handoff_agent_only":
        return { agentId: agent?.id ?? null, agentName: agent?.name ?? null };
      case "batch_schedule_cards": {
        const createdCards = [1, 2, 3].map((n) => ({
          cardId: mockId("card"),
          title: `Post ${n}`,
          listName,
          agentName: agent?.name ?? null,
        }));
        return { cardId: createdCards[0]?.cardId ?? null, client: input.client ?? null, listName, createdCards };
      }
      default:
        throw new ApiError(400, "pipeline.nothing", "Nothing to do for this step");
    }
  };

  const self: ApiClient["artifacts"] = {
    list: async (orgId, filters = {}) => (await listed(orgId, filters)).slice(0, PAGE),
    page: async (orgId, filters = {}, cursor) => {
      const all = await listed(orgId, filters);
      const at = Number(cursor ?? 0);
      const counts: Partial<Record<ArtifactKind, number>> = {};
      if (!cursor) for (const a of await listed(orgId, filters, true)) counts[a.kind] = (counts[a.kind] ?? 0) + 1;
      return {
        artifacts: all.slice(at, at + PAGE),
        nextCursor: at + PAGE < all.length ? String(at + PAGE) : null,
        ...(cursor ? {} : { counts }),
      };
    },
    get: async (orgId, id, version) => detail(orgId, await find(orgId, id), version),
    // The server counts by the person's own days; the fake counts by the test's clock, the agents' files only.
    week: async (orgId, who) => {
      const days = [0, 0, 0, 0, 0, 0, 0];
      const today = new Date(new Date().toDateString()).getTime();
      for (const a of await listed(orgId, { who: who ?? undefined }, true)) {
        const ago = Math.round((today - new Date(new Date(a.createdAt).toDateString()).getTime()) / 86_400_000);
        if (ago >= 0 && ago < 7) days[6 - ago] = (days[6 - ago] ?? 0) + 1;
      }
      return days;
    },
    // A live file's conversation (ADR 0199): a stable channel and root per file, as the server makes on first use.
    conversation: async (orgId, id) => {
      record("artifacts.conversation", orgId, id);
      await find(orgId, id);
      return { channelId: `file-conversation-${id}`, rootId: `file-root-${id}` };
    },
    keep: async (orgId, id) => {
      const s = await find(orgId, id);
      s.meta.inDrive = true;
      return view(orgId, s);
    },
    reply: async () => ({ id: mockId("msg") }),
    blockAct: async (_orgId, _id, act) => ({ act, done: true as const, messageId: null }),
    diagram: async () => {
      throw new ApiError(404, "not_found", "Diagram not found");
    },
    simulateDiagram: async () => {
      throw new ApiError(404, "not_found", "Diagram not found");
    },
    currentDiagramProposal: async () => ({ proposal: null }),
    proposeDiagram: async () => {
      throw new ApiError(404, "not_found", "Diagram not found");
    },
    activateDiagram: async () => {
      throw new ApiError(404, "not_found", "Diagram not found");
    },
    blockState: async (_orgId, id, version) => {
      const b = blockOf(id, version);
      return { id, version, state: { ...b.state }, changes: {}, rev: b.rev };
    },
    setBlockState: async (_orgId, id, version, values) => {
      const b = blockOf(id, version);
      b.state = { ...b.state, ...values };
      b.rev = Math.max(1, b.rev + 1);
      return { id, version, state: { ...b.state }, changes: {}, rev: b.rev };
    },
    blockPipelinePlan: async (orgId, id, input) => {
      record("artifacts.blockPipelinePlan", orgId, id, input);
      failing();
      const s = await find(orgId, id);
      return planFor(orgId, id, input?.version ?? s.meta.version);
    },
    blockPipelineApprove: async (orgId, id, input) => {
      record("artifacts.blockPipelineApprove", orgId, id, input);
      failing();
      const { spec, title } = await blockSpecOf(orgId, id, input.version);
      const classified = classifyContentBlock(spec, title);
      if (!classified.applicable) throw new ApiError(400, "pipeline.not_applicable", "No content to move on");
      const viewer = await ctx.lookup.me();
      const block = await writePipeline(orgId, id, input.version, (current) => ({
        ...(current ?? { executions: [] }),
        contentKind: current?.contentKind ?? classified.contentKind,
        stage: current?.stage ?? classified.initialStage,
        approvedAt: ctx.now().toISOString(),
        approvedBy: viewer?.user.id ?? "me",
        approvedByName: viewer?.user.name ?? null,
        approvedLabel: input.label ?? null,
        awaitingNextStep: true,
        lastSource: pipelineSetup.source,
      }));
      return { ok: true as const, block, plan: await planFor(orgId, id, input.version) };
    },
    blockPipelineExecute: async (orgId, id, input) => {
      record("artifacts.blockPipelineExecute", orgId, id, input);
      const before = readPipelineState((await sharedBlock(orgId, id, input.version)).state);
      const again = before?.executions.find((e) => e.clientRequestId === input.clientRequestId);
      if (again) {
        const block = await sharedBlock(orgId, id, input.version);
        return {
          ok: true as const,
          deduplicated: true,
          execution: again,
          block,
          plan: await planFor(orgId, id, input.version),
        };
      }
      const { spec, title } = await blockSpecOf(orgId, id, input.version);
      const classified = classifyContentBlock(spec, title);
      const done = await executeFor(orgId, input);
      const viewer = await ctx.lookup.me();
      const execution: PersistedPipelineExecution = {
        id: mockId("exec"),
        clientRequestId: input.clientRequestId,
        action: input.action,
        ...done,
        at: ctx.now().toISOString(),
        by: viewer?.user.id ?? "me",
      };
      const block = await writePipeline(orgId, id, input.version, (current) => {
        const base = current ?? { contentKind: classified.contentKind, stage: classified.initialStage, executions: [] };
        const keep = <K extends keyof PersistedPipelineState>(k: K, v: PersistedPipelineState[K] | undefined) =>
          v === undefined || v === null ? base[k] : v;
        return {
          ...base,
          approvedAt: base.approvedAt ?? execution.at,
          approvedBy: base.approvedBy ?? execution.by,
          awaitingNextStep: false,
          cardId: keep("cardId", done.cardId),
          client: keep("client", done.client),
          listId: keep("listId", done.listId),
          listName: keep("listName", done.listName),
          taskId: keep("taskId", done.taskId),
          taskNumber: keep("taskNumber", done.taskNumber),
          agentId: keep("agentId", done.agentId),
          agentName: keep("agentName", done.agentName),
          postId: keep("postId", done.postId),
          executions: [...base.executions, execution].slice(-20),
        };
      });
      return {
        ok: true as const,
        deduplicated: false,
        execution,
        block,
        plan: await planFor(orgId, id, input.version),
      };
    },
    drawBlock: async (_orgId, id, version, name, options) => ({
      id,
      version,
      state: { [name]: options[0] },
      changes: { [name]: { by: "me", name: "", at: new Date().toISOString(), drawn: options.length } },
      rev: 1,
    }),
    pressBlock: async () => ({ messageId: mockId("msg"), changed: false }),
    poll: async (_orgId, id) => openPoll(id),
    vote: async (_orgId, id) => openPoll(id),
    choices: async (_orgId, id) => ({ id, answer: null }),
    answerChoices: async (_orgId, id, picks, _clientId, others) => ({
      choices: {
        id,
        answer: { userId: "me", picks, messageId: null, at: new Date().toISOString(), ...(others ? { others } : {}) },
      },
      messageId: mockId("msg"),
    }),
    setSharing: async (orgId, id, sharing) => {
      record("artifacts.setSharing", orgId, id, sharing);
      const s = await find(orgId, id);
      const listed = [...(sharing.userIds ?? []), ...(sharing.roleIds ?? [])];
      if (sharing.mode === "people" && listed.length === 0) {
        throw new ApiError(400, "artifact.sharing_empty", "Choose who sees it");
      }
      s.meta.sharing =
        sharing.mode === "people"
          ? { mode: "people", userIds: sharing.userIds ?? [], roleIds: sharing.roleIds ?? [] }
          : { mode: sharing.mode, userIds: [], roleIds: [] };
      return view(orgId, s);
    },
    versions: async (orgId, id) =>
      (await find(orgId, id)).versions.map(({ content: _c, bytes: _b, ...v }) => clone(v)).reverse(),
    fileUrl: (orgId, id, options = {}) => {
      const params = new URLSearchParams();
      if (options.version) params.set("version", String(options.version));
      if (options.format) params.set("format", options.format);
      const qs = params.toString();
      return `/api/app/organizations/${orgId}/artifacts/${id}/file${qs ? `?${qs}` : ""}`;
    },
    pictureUrl: (orgId, id, options) =>
      `/api/app/organizations/${orgId}/artifacts/${id}/picture?size=${options.size}${options.version ? `&version=${options.version}` : ""}`,
    download: async (orgId, id, version) => {
      const { text, type } = serializeContent((await detail(orgId, await find(orgId, id), version)).content);
      return {
        url: `data:${type};charset=utf-8,${encodeURIComponent(text)}`,
        expiresAt: new Date(ctx.now().getTime() + 5 * 60_000).toISOString(),
      };
    },
    create: async (orgId, input) => {
      const author = await me();
      const at = ctx.now().toISOString();
      const s: Stored = {
        meta: {
          id: mockId("art"),
          kind: input.content.kind,
          title: input.title,
          version: 1,
          channelId: input.channelId ?? null,
          threadId: null,
          createdBy: author,
          updatedBy: author,
          createdAt: at,
          updatedAt: at,
        },
        versions: [{ version: 1, author, note: null, createdAt: at, content: clone(input.content) }],
      };
      (await store(orgId)).push(s);
      return detail(orgId, s);
    },
    upload: async (orgId, file, options = {}) => {
      record("artifacts.upload", orgId, file.name, options);
      if (file.size > MAX_FILE_BYTES) throw tooLarge();
      // A file that fails at the server (a name a test asked to fail, or the storage's own refusal).
      const failName = uploadFails?.();
      if (failName && file.name.includes(failName))
        throw new ApiError(413, "artifact.too_large", "The file is too large");
      const author = await me();
      const at = ctx.now().toISOString();
      const content = await fileContent(file);
      const s: Stored = {
        meta: {
          id: mockId("art"),
          kind: "file",
          title: options.title?.trim() || file.name,
          version: 1,
          channelId: options.channelId ?? null,
          threadId: options.threadId ?? null,
          createdBy: author,
          updatedBy: author,
          createdAt: at,
          updatedAt: at,
        },
        versions: [{ version: 1, author, note: null, createdAt: at, content, bytes: file }],
      };
      (await store(orgId)).push(s);
      return detail(orgId, s);
    },
    uploadVersion: async (orgId, id, file, options = {}) => {
      record("artifacts.uploadVersion", orgId, id, file.name, options);
      const s = await find(orgId, id);
      if (s.meta.kind !== "file") throw new Error("Só arquivos enviados ganham versão por upload.");
      if (file.size > MAX_FILE_BYTES) throw tooLarge();
      const author = await me();
      const at = ctx.now().toISOString();
      const version = s.meta.version + 1;
      s.versions.push({
        version,
        author,
        note: options.note?.trim() || null,
        createdAt: at,
        content: await fileContent(file),
        bytes: file,
      });
      Object.assign(s.meta, { version, updatedBy: author, updatedAt: at });
      return detail(orgId, s);
    },
    fileBlob: async (orgId, id, version) => {
      record("artifacts.fileBlob", orgId, id, version);
      const s = await find(orgId, id);
      const v = s.versions.find((x) => x.version === (version ?? s.meta.version));
      if (!v) throw new MockNotFoundError("Versão não encontrada.");
      if (v.bytes) return v.bytes;
      const { text, type } = serializeContent(v.content);
      return new Blob([text], { type });
    },
    update: async (orgId, id, input) => {
      const s = await find(orgId, id);
      if (input.baseVersion !== s.meta.version) throw new MockConflictError("Alguém salvou uma versão nova antes.");
      if (input.content.kind !== s.meta.kind) throw new Error("O tipo do arquivo não muda.");
      const author = await me();
      const at = ctx.now().toISOString();
      const version = s.meta.version + 1;
      s.versions.push({
        version,
        author,
        note: input.note?.trim() || null,
        createdAt: at,
        content: clone(input.content),
      });
      Object.assign(s.meta, { version, updatedBy: author, updatedAt: at, title: input.title ?? s.meta.title });
      return detail(orgId, s);
    },
    remove: async (orgId, id) => {
      record("artifacts.remove", id);
      const s = await find(orgId, id);
      s.deletedAt = ctx.now().toISOString();
    },
    trash: async (orgId) =>
      Promise.all(
        (await store(orgId))
          .filter((s) => s.deletedAt && !s.purged)
          .map(async (s) => ({
            ...(await view(orgId, s)),
            deletedAt: s.deletedAt as string,
            purgeAt: new Date(new Date(s.deletedAt as string).getTime() + 30 * 86_400_000).toISOString(),
          })),
      ),
    purge: async (orgId, id) => {
      record("artifacts.purge", id);
      const s = await find(orgId, id);
      if (!s.deletedAt) throw new MockNotFoundError("Arquivo não encontrado.");
      s.purged = true;
    },
    folders: async (orgId) => {
      const live = (await store(orgId)).filter((s) => !s.deletedAt && s.meta.inDrive !== false);
      return {
        folders: foldersOf(orgId).map((f) => ({ ...f, files: live.filter((s) => s.meta.folderId === f.id).length })),
        loose: live.filter((s) => !s.meta.folderId).length,
      };
    },
    createFolder: async (orgId, input) => {
      record("artifacts.createFolder", input);
      const parentId = input.parentId ?? null;
      if (foldersOf(orgId).some((f) => f.parentId === parentId && f.name.toLowerCase() === input.name.toLowerCase()))
        throw new ApiError(409, "drive.folder_exists", "A folder with that name is already there");
      const at = ctx.now().toISOString();
      const f: DriveFolder = {
        id: mockId("fld"),
        parentId,
        name: input.name,
        createdBy: await me(),
        createdAt: at,
        updatedAt: at,
      };
      foldersOf(orgId).push(f);
      return clone(f);
    },
    updateFolder: async (orgId, id, patch) => {
      record("artifacts.updateFolder", id, patch);
      const f = foldersOf(orgId).find((x) => x.id === id);
      if (!f) throw new MockNotFoundError("Pasta não encontrada.");
      if (patch.name !== undefined) f.name = patch.name;
      if (patch.parentId !== undefined) f.parentId = patch.parentId;
      return clone(f);
    },
    removeFolder: async (orgId, id) => {
      record("artifacts.removeFolder", id);
      const list = foldersOf(orgId);
      const f = list.find((x) => x.id === id);
      if (!f) throw new MockNotFoundError("Pasta não encontrada.");
      const files = (await store(orgId)).filter((s) => s.meta.folderId === id);
      for (const s of files) s.meta.folderId = f.parentId;
      const children = list.filter((x) => x.parentId === id);
      for (const c of children) c.parentId = f.parentId;
      list.splice(list.indexOf(f), 1);
      return { files: files.length, folders: children.length };
    },
    file: async (orgId, ids, folderId) => {
      record("artifacts.file", ids, folderId);
      const out: Artifact[] = [];
      for (const id of ids) {
        const s = await find(orgId, id);
        s.meta.folderId = folderId;
        out.push(await view(orgId, s));
      }
      return out;
    },
    keepDraft: async (orgId, id) => {
      record("artifacts.keepDraft", id);
      const s = await find(orgId, id);
      s.meta.expiresAt = null;
      return view(orgId, s);
    },
    restore: async (orgId, id) => {
      record("artifacts.restore", id);
      const s = await find(orgId, id);
      s.deletedAt = undefined;
      return detail(orgId, s);
    },
  };
  return self;
}

function seeds(): {
  title: string;
  agent: number;
  byPerson?: boolean;
  age: number;
  notes: (string | null)[];
  versions: ArtifactContent[];
}[] {
  const report = (extra: string) =>
    `# Incidente no checkout\n\nO erro \`TypeError\` em \`/api/checkout\` começou às 18:04, logo depois do último deploy.\n\n## O que aconteceu\n\n- 142 eventos desde ontem\n- Só afeta carrinhos vazios\n${extra}\n## Próximos passos\n\n1. Corrigir a validação do carrinho\n2. Adicionar um teste\n\n\`\`\`ts\nif (!cart.items.length) return empty();\n\`\`\`\n`;
  return [
    {
      title: "Relatório de incidente: checkout",
      agent: 1,
      byPerson: true,
      age: 180,
      notes: [null, "Acrescentei quem foi afetado."],
      versions: [
        { kind: "document", markdown: report("") },
        { kind: "document", markdown: report("- **38 clientes** tentaram pagar nesse período\n") },
      ],
    },
    {
      title: "Pedidos mais comuns nos reviews",
      agent: 2,
      age: 120,
      notes: [],
      versions: [
        {
          kind: "table",
          columns: ["Pedido", "Menções", "Nota média"],
          rows: [
            ["Modo offline", "31", "2,6"],
            ["Exportar em PDF", "18", "3,1"],
            ["Tema escuro", "12", "4,0"],
            ["Login com Google", "9", "3,8"],
          ],
        },
      ],
    },
    {
      title: "Corrige o checkout com carrinho vazio",
      agent: 0,
      age: 90,
      notes: [],
      versions: [
        {
          kind: "diff",
          files: [
            {
              path: "api/checkout.ts",
              patch:
                '@@ -10,6 +10,9 @@ export async function checkout(cart: Cart) {\n   const user = await currentUser();\n-  const total = cart.items.reduce(sum, 0);\n+  if (!cart.items.length) {\n+    return { ok: false, error: "empty_cart" };\n+  }\n+  const total = cart.items.reduce(sum, 0);\n   return charge(user, total);\n }\n',
            },
            {
              path: "api/checkout.test.ts",
              patch:
                '@@ -1,3 +1,7 @@\n import { checkout } from "./checkout";\n+\n+test("empty cart", async () => {\n+  expect(await checkout({ items: [] })).toEqual({ ok: false, error: "empty_cart" });\n+});\n',
            },
          ],
        },
      ],
    },
    {
      title: "Organograma do time",
      agent: 3,
      age: 60,
      notes: [],
      versions: [
        {
          kind: "diagram",
          mermaid:
            "flowchart TD\n  W[Walter] --> J[João]\n  W --> M[Mariana]\n  J --> A[Ada · agente]\n  J --> T[Atlas · agente]\n  W --> H[Theo · agente]\n  M --> L[Lia · agente]",
        },
      ],
    },
    {
      title: "Painel de erros da semana",
      agent: 1,
      age: 30,
      notes: [],
      versions: [
        {
          kind: "html",
          html: '<!doctype html><html><body style="font-family:sans-serif;padding:16px"><h1>Erros da semana</h1><p id="n">…</p><script>document.getElementById("n").textContent = "142 eventos, 3 issues abertas";</script></body></html>',
        },
      ],
    },
  ];
}
