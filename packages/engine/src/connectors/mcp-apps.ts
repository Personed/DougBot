import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { and, type Database, eq, isNotNull, schema } from "@talos/db";
import {
  boundedObject,
  cutBytes,
  isMcpAppMime,
  MCP_APP_LIMITS,
  MCP_APP_MIME,
  MCP_UI_EXTENSION,
  type McpAppInfo,
  uiResourceUri,
  utf8Bytes,
} from "@talos/ui/mcp-apps";
import { z } from "zod";
import { type ArtifactDeps, createMcpAppArtifact } from "../artifacts";
import { cutText, pgSafeText } from "../format";
import type { ArtifactLink } from "../run-tools";
import type { ToolContext } from "../tools/types";
import { personCardPlace } from "../works";

/**
 * MCP Apps (SEP-1865, docs/adr/doug-0133-mcp-apps-inline-cards.md): a connected server's tool may come with a
 * `ui://` page that shows its result. The page is read on the server, kept with the call's arguments and answer as a
 * conversation block on the agent's reply, and run by the apps inside the same sandbox with no network as a live
 * block's. Nothing here lets the page reach the server again.
 */

const { channelMembers, channels } = schema;

/** What every session tells a server it can show; one that doesn't know the extension ignores it. */
export const MCP_APP_CLIENT_CAPABILITIES = { extensions: { [MCP_UI_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } };

/** How long a view's page may take to read: past it the call answers with its words alone. */
export const MCP_APP_READ_TIMEOUT_MS = 5000;
/** The most views one run keeps: a call made over and over adds no more cards past it. */
export const MCP_APP_CARDS_PER_RUN = 8;
/** What the model reads under a result whose view was kept. */
export const MCP_APP_SHOWN_NOTE = "[This result is shown to the person as an interactive view under your reply.]";

export interface McpAppResource {
  uri: string;
  html: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A listed tool's view (`_meta.ui.resourceUri`, or the older `_meta["ui/resourceUri"]`), only a valid `ui://` address,
 * and whether it is for the view alone (`_meta.ui.visibility` without `model`), which no model is offered.
 */
export function toolUiMeta(tool: Record<string, unknown>): { uiResourceUri?: string; appOnly?: true } {
  const meta = isRecord(tool._meta) ? tool._meta : {};
  const ui = isRecord(meta.ui) ? meta.ui : {};
  const uri = uiResourceUri(ui.resourceUri) ?? uiResourceUri(meta["ui/resourceUri"]);
  const appOnly = Array.isArray(ui.visibility) && !ui.visibility.includes("model");
  return { ...(uri ? { uiResourceUri: uri } : {}), ...(appOnly ? { appOnly: true as const } : {}) };
}

/** A resource that is an app's page by its address and type, whether or not it can be kept: no model reads it. */
export const isAppResource = (resource: unknown): boolean =>
  isRecord(resource) &&
  typeof resource.uri === "string" &&
  resource.uri.startsWith("ui://") &&
  isMcpAppMime(resource.mimeType);

/**
 * An app's page from a resource's contents: a valid `ui://` address (`expected`: that one), exactly the app MIME type,
 * and HTML (as text, or base64) within the size limit. Null for anything else.
 */
export function appResourceOf(resource: unknown, expected?: string): McpAppResource | null {
  if (!isRecord(resource) || !isAppResource(resource)) return null;
  const uri = uiResourceUri(resource.uri);
  if (!uri || (expected !== undefined && uri !== expected)) return null;
  let html = typeof resource.text === "string" ? resource.text : null;
  if (html === null && typeof resource.blob === "string") {
    if (resource.blob.length > Math.ceil(MCP_APP_LIMITS.htmlBytes / 3) * 4 + 4) return null;
    html = Buffer.from(resource.blob, "base64").toString("utf8");
  }
  if (html === null || html.length > MCP_APP_LIMITS.htmlBytes || !html.trim()) return null;
  return utf8Bytes(html) > MCP_APP_LIMITS.htmlBytes ? null : { uri, html };
}

const READ_RESULT = z.looseObject({ contents: z.array(z.unknown()) });

/** A tool's view read on the call's own session. Never throws: a view that can't be read leaves the result as text. */
export async function readAppResource(
  client: Pick<Client, "request">,
  uri: string,
  timeoutMs = MCP_APP_READ_TIMEOUT_MS,
): Promise<McpAppResource | null> {
  if (!uiResourceUri(uri)) return null;
  try {
    const res = await client.request({ method: "resources/read", params: { uri } }, READ_RESULT, {
      timeout: timeoutMs,
    });
    for (const contents of res.contents.slice(0, 10)) {
      const found = appResourceOf(contents, uri);
      if (found) return found;
    }
  } catch {
    // The tool already answered: its words are the result.
  }
  return null;
}

/** What a call showed, before it is kept. */
export interface McpAppCall {
  /** The connection's name, as people read it. */
  server: string;
  tool: string;
  title: string;
  service?: string;
  icon?: string;
  input: Record<string, unknown>;
  resource: McpAppResource;
  /** The result's words, and its `structuredContent` when it sent one. */
  text: string;
  structured?: unknown;
  /** Masks what was sent to open the session, wherever the server repeats it. */
  redact?: (text: string) => string;
}

/** The view's page and what it is told, within every limit. */
export function mcpAppOf(call: McpAppCall): { html: string; app: McpAppInfo } {
  const redact = call.redact ?? ((s: string) => s);
  const said = redact(pgSafeText(call.text));
  const text = cutBytes(said, MCP_APP_LIMITS.textBytes);
  const input = boundedObject(call.input, MCP_APP_LIMITS.inputBytes, redact);
  const structured = boundedObject(call.structured, MCP_APP_LIMITS.structuredBytes, redact);
  const truncated = text.length < said.length || !input || (call.structured !== undefined && !structured);
  const named = (s: string, max: number) => cutText(redact(pgSafeText(s)).replace(/\s+/g, " ").trim(), max);
  return {
    html: redact(call.resource.html),
    app: {
      uri: redact(call.resource.uri),
      server: named(call.server, 120),
      tool: named(call.tool, 120),
      title: named(call.title, 160) || named(call.tool, 120),
      ...(call.service ? { service: call.service } : {}),
      ...(call.icon ? { icon: call.icon } : {}),
      input: input ?? {},
      result: {
        content: text ? [{ type: "text", text }] : [],
        ...(structured ? { structuredContent: structured } : {}),
      },
      ...(truncated ? { truncated: true } : {}),
    },
  };
}

/** A DM whose only person is `personId`: where what a person's own connection answered may be shown whole. */
async function readsAlone(db: Database, orgId: string, channelId: string, personId: string) {
  const people = await db
    .select({ userId: channelMembers.userId, kind: channels.kind })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId), isNotNull(channelMembers.userId)));
  return people.length === 1 && people[0]?.kind === "dm" && people[0].userId === personId;
}

/**
 * Keeps a call's view as a new conversation block on the run's reply: each call its own card, never replacing an
 * earlier one. Null when there is nowhere to show it or it couldn't be kept; the tool's answer stands either way.
 */
export function createMcpAppCards(deps: {
  artifacts?: ArtifactDeps;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}) {
  /** Cards kept per run, the latest runs only. */
  const kept = new Map<string, number>();
  return async (
    ctx: ToolContext,
    call: McpAppCall,
    /** The person whose own connection answered; null for the team's. */
    ownerUserId: string | null,
  ): Promise<ArtifactLink | null> => {
    const { artifacts } = deps;
    // A background run speaks only through `hand_off`: nothing of its room is on a reply.
    if (!artifacts || !ctx.runId || ctx.background) return null;
    const n = kept.get(ctx.runId) ?? 0;
    if (n >= MCP_APP_CARDS_PER_RUN) return null;
    kept.delete(ctx.runId);
    kept.set(ctx.runId, n + 1);
    if (kept.size > 500) kept.delete(kept.keys().next().value as string);
    try {
      const place = await personCardPlace(ctx.db, ctx);
      // A card shows the whole answer: from a person's own connection, only where that person alone reads it.
      if (ownerUserId && !(await readsAlone(ctx.db, ctx.orgId, place.channelId, ownerUserId))) return null;
      const { html, app } = mcpAppOf(call);
      const saved = await createMcpAppArtifact(
        { ...artifacts, db: ctx.db },
        {
          type: "agent",
          agentId: ctx.agentId,
          channelId: place.channelId,
          threadId: place.threadId,
          runId: ctx.runId,
        },
        ctx.orgId,
        { html, app },
      );
      return { id: saved.id, version: saved.version, title: saved.title };
    } catch (error) {
      deps.log?.warn("connector view not kept", {
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        tool: call.tool,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };
}
