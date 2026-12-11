import { and, type Executor, inArray, schema } from "@talos/db";
import { CONNECTOR_CATALOG } from "./connectors/catalog";
import { toolPrefixOfConnection } from "./connectors/connections";
import { exposedToolName } from "./connectors/mcp";
import { composioToolName, presetForServer } from "./connectors/presets";
import type { Approval } from "./tools/gateway";

/**
 * Post and message drafts on their cards (docs/adr/doug-0140-post-draft-cards.md): a post or a direct message an agent
 * drafted on X, Instagram or LinkedIn, as the apps draw it, like the post it will be (the account, the words, what it
 * carries, who a message goes to), with Discard and Post under it. The server alone says which approvals are drafts and
 * what each shows; the apps never read a tool's name or params for it.
 */

const { agentRunSteps, connectorConnections } = schema;

export type PostNetwork = "x" | "instagram" | "linkedin";

export interface PostDraft {
  network: PostNetwork;
  /** A post on the account's feed, or a direct message to one person. */
  kind: "post" | "message";
  /** The account it goes from as the network shows it (`@acme`), or null when the connection doesn't say. */
  account: string | null;
  /** Who a message goes to (`@ana`, or the network's id for them); null for a post. */
  to: string | null;
  /** Its words as they will go out; empty for a picture alone. */
  text: string;
  /** Pictures and videos it carries (Drive files or links), counted. */
  media: number;
  /** The link a LinkedIn share carries, when it has one. */
  link: string | null;
}

/** What one connector's tool drafts, by its own name. */
interface DraftTool {
  kind: PostDraft["kind"];
  /** Where its words are, in order of preference. */
  text: readonly string[];
  to?: readonly string[];
  media?: readonly string[];
  link?: readonly string[];
  /** Instagram publishes a container made by an earlier call: its words are that call's. */
  container?: { tool: string; idKey: string };
}

const TEXT = ["text", "commentary", "caption", "message", "content", "body"] as const;

/** Our own connectors' drafts (`drafts` in the catalog), by connector and verb. */
const NATIVE: Record<string, { network: PostNetwork; tools: Record<string, DraftTool> }> = {
  x: {
    network: "x",
    tools: {
      create_post: { kind: "post", text: ["text"], media: ["media"] },
      send_direct_message: { kind: "message", text: ["text"], to: ["to"] },
    },
  },
};

/** Composio's drafts (`drafts` on the preset's way), by preset and action. */
const COMPOSIO: Record<string, { network: PostNetwork; tools: Record<string, DraftTool> }> = {
  instagram: {
    network: "instagram",
    tools: {
      INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH: {
        kind: "post",
        text: TEXT,
        container: { tool: "INSTAGRAM_POST_IG_USER_MEDIA", idKey: "creation_id" },
      },
      INSTAGRAM_SEND_TEXT_MESSAGE: { kind: "message", text: TEXT, to: ["recipient_id", "recipient", "to"] },
      INSTAGRAM_SEND_IMAGE: {
        kind: "message",
        text: TEXT,
        to: ["recipient_id", "recipient", "to"],
        media: ["image_url", "image", "url"],
      },
    },
  },
  linkedin: {
    network: "linkedin",
    tools: {
      LINKEDIN_CREATE_LINKED_IN_POST: { kind: "post", text: TEXT, media: ["images", "image", "media"] },
      LINKEDIN_CREATE_ARTICLE_OR_URL_SHARE: {
        kind: "post",
        text: TEXT,
        link: ["source_url", "url", "article_url", "link"],
      },
      LINKEDIN_CREATE_VIDEO_POST: { kind: "post", text: TEXT, media: ["video", "video_urn", "video_url"] },
    },
  },
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const firstText = (params: Record<string, unknown>, keys: readonly string[]) => {
  for (const k of keys) {
    const v = str(params[k]).trim();
    if (v) return v;
  }
  return "";
};
const mediaCount = (params: Record<string, unknown>, keys: readonly string[] | undefined) => {
  let n = 0;
  for (const k of keys ?? []) {
    const v = params[k];
    if (Array.isArray(v)) n += v.filter((x) => (typeof x === "string" ? x.trim() : x)).length;
    else if (typeof v === "string" ? v.trim() : v && typeof v === "object") n += 1;
  }
  return n;
};
const handle = (v: string | null) => {
  const t = (v ?? "").trim();
  if (!t) return null;
  return /^[A-Za-z0-9_.]{1,30}$/.test(t) ? `@${t}` : t;
};

/** A tool's draft, with where its words are; null for any call that isn't a draft. */
function draftToolOf(
  row: Pick<Approval, "tool">,
  connection: { connector: string; serverUrl: string | null; label: string; toolPrefix: string },
): { network: PostNetwork; tool: DraftTool; prefix: string; ownOf: (action: string) => string } | null {
  const prefix = toolPrefixOfConnection(connection);
  const native = NATIVE[connection.connector];
  if (native && CONNECTOR_CATALOG[connection.connector]?.native) {
    const named = prefix.replace(/-/g, "_");
    for (const [verb, tool] of Object.entries(native.tools)) {
      if (CONNECTOR_CATALOG[connection.connector]?.tools[verb]?.drafts && row.tool === exposedToolName(named, verb)) {
        return { network: native.network, tool, prefix: named, ownOf: (v) => v };
      }
    }
    return null;
  }
  const preset = presetForServer(connection.serverUrl);
  const way = preset?.composio;
  const service = preset ? COMPOSIO[preset.id] : undefined;
  if (!way || !service) return null;
  const ownOf = (action: string) => composioToolName(way, action);
  for (const [action, tool] of Object.entries(service.tools)) {
    if ((way.drafts ?? []).includes(action) && row.tool === exposedToolName(prefix, ownOf(action))) {
      return { network: service.network, tool, prefix, ownOf };
    }
  }
  return null;
}

/**
 * The drafts among these approvals, by id. One read of their connections, and for an Instagram publish one read of its
 * run's calls, to find the container whose words it posts.
 */
export async function postDrafts(db: Executor, rows: readonly Approval[]): Promise<Map<string, PostDraft>> {
  const out = new Map<string, PostDraft>();
  const ids = [...new Set(rows.flatMap((r) => r.connectionId ?? []))];
  if (ids.length === 0) return out;
  const connections = await db
    .select({
      id: connectorConnections.id,
      connector: connectorConnections.connector,
      serverUrl: connectorConnections.serverUrl,
      label: connectorConnections.label,
      accountLabel: connectorConnections.accountLabel,
      toolPrefix: connectorConnections.toolPrefix,
    })
    .from(connectorConnections)
    .where(inArray(connectorConnections.id, ids));
  const byId = new Map(connections.map((c) => [c.id, c]));
  const found: { row: Approval; draft: NonNullable<ReturnType<typeof draftToolOf>> }[] = [];
  for (const row of rows) {
    const connection = row.connectionId ? byId.get(row.connectionId) : undefined;
    const draft = connection ? draftToolOf(row, connection) : null;
    if (draft) found.push({ row, draft });
  }
  if (found.length === 0) return out;
  const containerRuns = [
    ...new Set(found.flatMap(({ row, draft }) => (draft.tool.container && row.runId ? [row.runId] : []))),
  ];
  const steps = containerRuns.length
    ? await db
        .select({ runId: agentRunSteps.runId, kind: agentRunSteps.kind, data: agentRunSteps.data })
        .from(agentRunSteps)
        .where(
          and(inArray(agentRunSteps.runId, containerRuns), inArray(agentRunSteps.kind, ["tool_call", "tool_result"])),
        )
        .orderBy(agentRunSteps.runId, agentRunSteps.seq)
    : [];
  for (const { row, draft } of found) {
    const connection = byId.get(row.connectionId ?? "");
    let params = row.params;
    const container = draft.tool.container;
    if (container) {
      // The container the publish names: the call whose answer holds its id, in the same run.
      const id = str(row.params[container.idKey]).trim();
      const name = exposedToolName(draft.prefix, draft.ownOf(container.tool));
      const answered = id
        ? steps.find(
            (s) =>
              s.runId === row.runId &&
              s.kind === "tool_result" &&
              s.data.name === name &&
              str(s.data.content).includes(id),
          )
        : undefined;
      const call = answered
        ? steps.find((s) => s.kind === "tool_call" && s.data.toolUseId === answered.data.toolUseId)
        : undefined;
      const input = call?.data.input;
      if (input && typeof input === "object") params = input as Record<string, unknown>;
      else params = {};
    }
    out.set(row.id, {
      network: draft.network,
      kind: draft.tool.kind,
      account: handle(connection?.accountLabel ?? null),
      to: draft.tool.to ? handle(firstText(row.params, draft.tool.to)) : null,
      text: firstText(params, draft.tool.text),
      media: container
        ? mediaCount(params, ["image_url", "video_url", "children", "media"])
        : mediaCount(params, draft.tool.media),
      link: draft.tool.link ? firstText(params, draft.tool.link) || null : null,
    });
  }
  return out;
}
