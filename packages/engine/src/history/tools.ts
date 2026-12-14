import type { BlobStoreResolver } from "@talos/adapters";
import { z } from "zod";
import { redactCredentials, scrubSignIns } from "../tool-detail";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { neutralizeUntrusted } from "../untrusted";
import {
  type ConversationScope,
  HISTORY_UNAVAILABLE_MESSAGE,
  type HistoryAttachment,
  type HistoryMessageRow,
  HistoryReferenceUnavailable,
  loadBlockTextForMessage,
  readConversationHistory,
  resolveConversationScope,
  verifyEntriesUnchanged,
} from "./queries";
import { loadCapturedWorkSteps } from "./work-steps";

/**
 * Conversation-bound history recall tools (`history_search` and `history_read`,
 * docs/adr/doug-0092-history-recall-and-session-handoff.md).
 *
 * Invariants:
 * - Strictly bound to the calling conversation (`ctx.orgId`, `ctx.agentId`, `ctx.channelId`, `ctx.threadRootId`,
 *   `ctx.runId`) and the active `conversation_sessions` ("Nova sessão") window.
 * - Zero model calls (`history_search` scans `messages` directly with database-anchored keyset pagination).
 * - Hard output caps: `history_search` <= 8,000 serialized chars (5 default, 10 max, <= 400-char centered excerpt);
 *   `history_read` <= 16,000 serialized chars (10 default, 20 max, offset/nextOffset, optional captured work steps).
 */

export const HISTORY_SEARCH_TOOL = "history_search";
export const HISTORY_READ_TOOL = "history_read";

export const HISTORY_SEARCH_MAX_CHARS = 8_000;
export const HISTORY_READ_MAX_CHARS = 16_000;
export const HISTORY_SEARCH_EXCERPT_CHARS = 400;
export const HISTORY_READ_SLICE_CHARS = 12_000;
export const HISTORY_WORK_STEPS_SLICE_CHARS = 4_000;
export const HISTORY_WORK_STEPS_ESCAPED_MAX = 6_000;
export const SEARCH_SCAN_ROWS = 200;

const RELATIVE_BOUND = /^(\d{1,4})([mhdw])$/;
const DATE_BOUND = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const UNIT_MS: Readonly<Record<string, number>> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

export function windowBound(text: string, now: number): string | null {
  if (text.length > 40) return null;
  const relative = RELATIVE_BOUND.exec(text);
  const unit = relative ? UNIT_MS[relative[2] ?? ""] : undefined;
  if (relative && unit !== undefined) {
    return new Date(now - Number(relative[1]) * unit).toISOString();
  }
  const date = DATE_BOUND.exec(text);
  if (date) {
    const day = new Date(Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])));
    return day.getUTCDate() === Number(date[3]) && day.getUTCMonth() === Number(date[2]) - 1 ? day.toISOString() : null;
  }
  const time = ISO_TIME.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

const SEARCH_TERMS = /"([^"]+)"|(\S+)/gu;

export function searchTerms(query: string): string[] {
  return [...query.toLowerCase().matchAll(SEARCH_TERMS)].flatMap((match) => {
    const term = (match[1] ?? match[2]?.replace(/^"+|"+$/gu, "") ?? "").trim();
    return term ? [term] : [];
  });
}

export function searchMatch(text: string, terms: readonly string[]): number {
  if (terms.length === 0) return -1;
  const lower = text.toLowerCase();
  let first = lower.length;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index < 0) return -1;
    first = Math.min(first, index);
  }
  return first;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Slices `[start, end)` without splitting a UTF-16 surrogate pair at either boundary. */
export function safeSlice(text: string, start: number, end: number): { offset: number; slice: string } {
  let s = Math.max(0, Math.min(start, text.length));
  if (s > 0 && s < text.length && isLowSurrogate(text.charCodeAt(s)) && isHighSurrogate(text.charCodeAt(s - 1))) {
    s += 1;
  }
  let e = Math.max(s, Math.min(end, text.length));
  if (e > s && e < text.length && isHighSurrogate(text.charCodeAt(e - 1)) && isLowSurrogate(text.charCodeAt(e))) {
    e -= 1;
  }
  return { offset: s, slice: text.slice(s, e) };
}

function cleanText(text: string, untrusted: boolean): string {
  const scrubbed = scrubSignIns(redactCredentials(text), "••••").text;
  return untrusted ? neutralizeUntrusted(scrubbed) : scrubbed;
}

const idSchema = z.string().min(1).max(512);
const cursorTextSchema = z.string().min(1).max(4096);

const cursorPayloadSchema = z.strictObject({
  v: z.literal(1),
  scope: z.enum(["thread", "channel"]),
  channelId: idSchema,
  threadRootId: idSchema.nullable(),
  resetSessionId: idSchema.nullable(),
  anchorMessageId: idSchema,
  query: z.string().nullable(),
});

export type HistoryCursorPayload = z.infer<typeof cursorPayloadSchema>;

function encodeCursor(scope: ConversationScope, anchorMessageId: string, query: string | null): string {
  const payload: HistoryCursorPayload = {
    v: 1,
    scope: scope.kind,
    channelId: scope.channelId,
    threadRootId: scope.threadRootId,
    resetSessionId: scope.resetSessionId,
    anchorMessageId,
    query,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(text: string): HistoryCursorPayload | null {
  try {
    const raw = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    return cursorPayloadSchema.parse(raw);
  } catch {
    return null;
  }
}

const NO_MATCH_HINT = "No message holds all the words. Search again with fewer or shorter words.";
const READ_CURSOR_HINT = "Send nextCursor to history_read as before for older messages.";

const searchSchema = z.strictObject({
  query: z.string().trim().min(1, "query must not be empty.").max(200),
  after: z
    .string()
    .trim()
    .refine((text) => windowBound(text, Date.now()) !== null, "Use 24h, 7d, a date or an ISO time.")
    .optional(),
  cursor: cursorTextSchema.optional(),
  limit: z.number().int().min(1).max(10).optional(),
});

const readSchema = z
  .strictObject(
    {
      messageId: idSchema.optional(),
      before: cursorTextSchema.optional(),
      offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      limit: z.number().int().min(1).max(20).optional(),
      includeWorkSteps: z.boolean().optional(),
      workStepsOffset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    },
    {
      error: (issue) =>
        issue.code === "unrecognized_keys" && issue.keys.includes("cursor")
          ? `There is no cursor argument. ${READ_CURSOR_HINT}`
          : undefined,
    },
  )
  .refine(
    (value) =>
      !(value.messageId && value.before) &&
      (value.offset === undefined || Boolean(value.messageId)) &&
      (value.workStepsOffset === undefined || Boolean(value.messageId && value.includeWorkSteps)),
    {
      message:
        "Pass either messageId or before (not both); offset requires messageId; workStepsOffset requires messageId and includeWorkSteps: true.",
    },
  );

export interface HistoryEntry {
  messageId: string;
  author: "user" | "assistant";
  authorName: string;
  sentTo?: string[];
  createdAt: string;
  answeredBy?: { id: string; name: string };
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
  attachments: HistoryAttachment[];
  workSteps?: string;
  workStepsOffset?: number;
  nextWorkStepsOffset?: number | null;
  attachmentsOmitted?: number;
  page?: string;
}

export interface HistoryPageResult {
  messages: HistoryEntry[];
  nextCursor: string | null;
  order: "newest-first";
  more?: boolean;
  next?: string;
}

function fitEntryToMaximum(
  result: HistoryPageResult,
  entry: HistoryEntry,
  fullText: string,
  offset: number,
  maximum: number,
): void {
  if (entry.attachments.length > 0) {
    entry.attachmentsOmitted = entry.attachments.length;
    entry.attachments = [];
  }
  if (JSON.stringify(result).length <= maximum) return;

  const original = entry.text;
  let low = 0;
  let high = original.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const { slice } = safeSlice(original, 0, mid);
    entry.text = slice;
    entry.nextOffset = offset + slice.length < fullText.length ? offset + slice.length : null;
    if (JSON.stringify(result).length <= maximum) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const { slice } = safeSlice(original, 0, low);
  entry.text = slice;
  entry.nextOffset = offset + slice.length < fullText.length ? offset + slice.length : null;
}

async function runHistorySearch(
  rawInput: Record<string, unknown>,
  ctx: ToolContext,
  blobs?: BlobStoreResolver,
): Promise<ToolOutput> {
  const parsed = searchSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return {
      content: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      isError: true,
    };
  }
  const input = parsed.data;
  const terms = searchTerms(input.query);
  if (terms.length === 0) {
    return { content: "Invalid input: query must include at least one search word.", isError: true };
  }

  let scope: ConversationScope;
  try {
    scope = await resolveConversationScope(ctx.db, {
      orgId: ctx.orgId,
      agentId: ctx.agentId,
      channelId: ctx.channelId,
      threadRootId: ctx.threadRootId,
      runId: ctx.runId,
    });
  } catch (err) {
    return {
      content: err instanceof Error ? err.message : HISTORY_UNAVAILABLE_MESSAGE,
      isError: true,
    };
  }

  let cursor: HistoryCursorPayload | null = null;
  if (input.cursor !== undefined) {
    cursor = decodeCursor(input.cursor);
    if (
      !cursor ||
      cursor.scope !== scope.kind ||
      cursor.channelId !== scope.channelId ||
      cursor.threadRootId !== scope.threadRootId ||
      cursor.resetSessionId !== scope.resetSessionId ||
      cursor.query !== input.query
    ) {
      return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
    }
  }

  const after = input.after === undefined ? null : windowBound(input.after, Date.now());
  const limit = input.limit ?? 5;

  let page: { resetSessionId: string | null; messages: HistoryMessageRow[] };
  try {
    page = await readConversationHistory(ctx.db, scope, {
      limit: SEARCH_SCAN_ROWS + 1,
      ...(cursor ? { before: cursor.anchorMessageId } : {}),
    });
  } catch {
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }

  if (cursor && cursor.resetSessionId !== page.resetSessionId) {
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }

  const result: HistoryPageResult = {
    messages: [],
    nextCursor: null,
    order: "newest-first",
  };

  const scanned = page.messages.slice(0, SEARCH_SCAN_ROWS);
  const includedRows: HistoryMessageRow[] = [];
  let more = page.messages.length > SEARCH_SCAN_ROWS;

  for (const row of scanned) {
    if (result.messages.length === limit) {
      more = true;
      break;
    }
    const iso = row.createdAt.toISOString();
    if (after !== null && iso < after) {
      more = false;
      break;
    }
    const untrusted = row.meta?.readOutside === true;
    const text = cleanText(row.body, untrusted);
    const match = searchMatch(text, terms);
    if (match < 0) {
      result.nextCursor = encodeCursor(scope, row.id, input.query);
      continue;
    }

    const rawStart = Math.max(0, match - 100);
    const { offset, slice: excerpt } = safeSlice(text, rawStart, rawStart + HISTORY_SEARCH_EXCERPT_CHARS);
    const blockPage = await loadBlockTextForMessage(ctx.db, scope.orgId, row, {
      includeText: false,
      blobs,
    });

    const entry: HistoryEntry = {
      messageId: row.id,
      author: row.author,
      authorName: cleanText(row.authorName, false),
      ...(row.sentTo ? { sentTo: row.sentTo } : {}),
      createdAt: iso,
      ...(row.answeredBy ? { answeredBy: { id: row.answeredBy.id, name: cleanText(row.answeredBy.name, false) } } : {}),
      text: excerpt,
      offset,
      nextOffset: offset + excerpt.length < text.length ? offset + excerpt.length : null,
      totalCharacters: text.length,
      attachments: [],
      ...(blockPage ? { page: `${blockPage.title}: history_read with this messageId gives the page text.` } : {}),
    };

    result.messages.push(entry);
    includedRows.push(row);
    result.nextCursor = encodeCursor(scope, row.id, input.query);

    if (JSON.stringify(result).length > HISTORY_SEARCH_MAX_CHARS) {
      if (result.messages.length > 1) {
        result.messages.pop();
        includedRows.pop();
        const lastId = result.messages.at(-1)?.messageId ?? row.id;
        result.nextCursor = encodeCursor(scope, lastId, input.query);
        more = true;
        break;
      }
      fitEntryToMaximum(result, entry, text, offset, HISTORY_SEARCH_MAX_CHARS);
    }
  }

  if (!more) {
    result.nextCursor = null;
  }
  result.more = more;
  if (result.messages.length === 0 && !more) {
    result.next = NO_MATCH_HINT;
  } else if (result.nextCursor) {
    result.next =
      "Send nextCursor as cursor with the same query for older matches, or call history_read with a messageId.";
  }

  try {
    await verifyEntriesUnchanged(ctx.db, scope, includedRows);
  } catch (err) {
    return {
      content: err instanceof Error ? err.message : HISTORY_UNAVAILABLE_MESSAGE,
      isError: true,
    };
  }

  const serialized = JSON.stringify(result);
  if (serialized.length > HISTORY_SEARCH_MAX_CHARS) {
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }
  return { content: serialized };
}

async function runHistoryRead(
  rawInput: Record<string, unknown>,
  ctx: ToolContext,
  blobs?: BlobStoreResolver,
): Promise<ToolOutput> {
  const parsed = readSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return {
      content: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      isError: true,
    };
  }
  const input = parsed.data;

  let scope: ConversationScope;
  try {
    scope = await resolveConversationScope(ctx.db, {
      orgId: ctx.orgId,
      agentId: ctx.agentId,
      channelId: ctx.channelId,
      threadRootId: ctx.threadRootId,
      runId: ctx.runId,
    });
  } catch (err) {
    return {
      content: err instanceof Error ? err.message : HISTORY_UNAVAILABLE_MESSAGE,
      isError: true,
    };
  }

  const cursor = input.before !== undefined ? decodeCursor(input.before) : null;
  const beforeMessageId = input.before !== undefined && cursor === null ? input.before : null;

  if (
    cursor &&
    (cursor.scope !== scope.kind ||
      cursor.channelId !== scope.channelId ||
      cursor.threadRootId !== scope.threadRootId ||
      cursor.resetSessionId !== scope.resetSessionId ||
      cursor.query !== null)
  ) {
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }

  const limit = input.limit ?? 10;
  let page: { resetSessionId: string | null; messages: HistoryMessageRow[] };
  try {
    page = await readConversationHistory(ctx.db, scope, {
      limit: input.messageId ? 1 : limit + 1,
      ...(cursor ? { before: cursor.anchorMessageId } : beforeMessageId ? { before: beforeMessageId } : {}),
      ...(input.messageId ? { messageId: input.messageId } : {}),
    });
  } catch (err) {
    if (err instanceof HistoryReferenceUnavailable) {
      if (input.messageId !== undefined) {
        return {
          content:
            "This conversation has no such message. Use a messageId from an earlier answer of this conversation.",
          isError: true,
        };
      }
      if (beforeMessageId !== null) {
        return {
          content: "Use nextCursor or a messageId from an earlier answer of this conversation.",
          isError: true,
        };
      }
    }
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }

  if (cursor && cursor.resetSessionId !== page.resetSessionId) {
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }

  const sliceRows = page.messages.slice(0, limit);
  const stepsByRun = input.includeWorkSteps
    ? await loadCapturedWorkSteps(ctx.db, {
        orgId: scope.orgId,
        channelId: scope.channelId,
        runIds: sliceRows.flatMap((m) => (m.agentRunId ? [m.agentRunId] : [])),
        dmReads: scope.dmReads,
      })
    : new Map<string, string>();

  const result: HistoryPageResult = {
    messages: [],
    nextCursor: null,
    order: "newest-first",
    next: READ_CURSOR_HINT,
  };

  let more = page.messages.length > limit;
  const includedRows: HistoryMessageRow[] = [];

  for (const row of sliceRows) {
    if (result.messages.length === limit) {
      more = true;
      break;
    }

    const blockPage = await loadBlockTextForMessage(ctx.db, scope.orgId, row, {
      includeText: Boolean(input.messageId),
      blobs,
    });
    const combinedRaw =
      blockPage?.text !== null && blockPage?.text !== undefined
        ? row.body
          ? `${row.body}\n\n${blockPage.text}`
          : blockPage.text
        : row.body;
    const text = cleanText(combinedRaw, row.meta?.readOutside === true);

    const reqOffset = input.offset ?? 0;
    if (reqOffset > text.length) {
      return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
    }
    const { offset, slice: excerpt } = safeSlice(text, reqOffset, reqOffset + HISTORY_READ_SLICE_CHARS);

    const entry: HistoryEntry = {
      messageId: row.id,
      author: row.author,
      authorName: cleanText(row.authorName, false),
      ...(row.sentTo ? { sentTo: row.sentTo } : {}),
      createdAt: row.createdAt.toISOString(),
      ...(row.answeredBy ? { answeredBy: { id: row.answeredBy.id, name: cleanText(row.answeredBy.name, false) } } : {}),
      text: excerpt,
      offset,
      nextOffset: offset + excerpt.length < text.length ? offset + excerpt.length : null,
      totalCharacters: text.length,
      attachments: row.attachments.map((file) => ({
        id: file.id,
        name: cleanText(file.name, false),
        mimeType: cleanText(file.mimeType, false),
        size: file.size,
      })),
      ...(blockPage && !input.messageId
        ? {
            page: `${blockPage.title}: history_read with this messageId gives the page text.`,
          }
        : {}),
    };

    if (input.includeWorkSteps) {
      const steps = row.agentRunId ? stepsByRun.get(row.agentRunId) : undefined;
      const stepText = cleanText(steps ?? "Captured work steps are unavailable.", false);
      const stepOffset = input.workStepsOffset ?? 0;
      if (stepOffset > stepText.length) {
        return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
      }
      let size = Math.min(HISTORY_WORK_STEPS_SLICE_CHARS, stepText.length - stepOffset);
      while (
        size > 0 &&
        JSON.stringify(JSON.stringify(stepText.slice(stepOffset, stepOffset + size))).length >
          HISTORY_WORK_STEPS_ESCAPED_MAX
      ) {
        size = Math.floor(size / 2);
      }
      const { slice: stepSlice } = safeSlice(stepText, stepOffset, stepOffset + size);
      entry.workSteps = stepSlice;
      entry.workStepsOffset = stepOffset;
      entry.nextWorkStepsOffset =
        stepOffset + stepSlice.length < stepText.length ? stepOffset + stepSlice.length : null;
    }

    result.messages.push(entry);
    includedRows.push(row);
    result.nextCursor = encodeCursor(scope, row.id, null);

    if (JSON.stringify(result).length > HISTORY_READ_MAX_CHARS) {
      if (result.messages.length > 1) {
        result.messages.pop();
        includedRows.pop();
        const lastId = result.messages.at(-1)?.messageId ?? row.id;
        result.nextCursor = encodeCursor(scope, lastId, null);
        more = true;
        break;
      }
      fitEntryToMaximum(result, entry, text, offset, HISTORY_READ_MAX_CHARS);
    }
  }

  if (!more) {
    result.nextCursor = null;
  }
  if (result.nextCursor === null) {
    delete result.next;
  }

  try {
    await verifyEntriesUnchanged(ctx.db, scope, includedRows);
  } catch (err) {
    return {
      content: err instanceof Error ? err.message : HISTORY_UNAVAILABLE_MESSAGE,
      isError: true,
    };
  }

  const serialized = JSON.stringify(result);
  if (serialized.length > HISTORY_READ_MAX_CHARS) {
    return { content: HISTORY_UNAVAILABLE_MESSAGE, isError: true };
  }
  return { content: serialized };
}

/**
 * Built-in tool source providing `history_search` and `history_read` under `context:read`
 * (docs/adr/doug-0092-history-recall-and-session-handoff.md).
 */
export function createHistoryToolSource(deps: { blobs?: BlobStoreResolver } = {}): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: HISTORY_SEARCH_TOOL,
      scope: "context:read",
      description:
        "Search earlier messages in this conversation. after: 24h, 7d, a YYYY-MM-DD date or an ISO timestamp. history_read with a messageId or nextCursor as before gives more.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: {
            type: "string",
            minLength: 1,
            maxLength: 200,
            description: "Words or quoted phrases to find in this conversation's messages (1–200 characters).",
          },
          after: {
            type: "string",
            maxLength: 40,
            description: "Only messages at or after this bound: 24h, 7d, YYYY-MM-DD, or an ISO timestamp.",
          },
          cursor: {
            type: "string",
            minLength: 1,
            maxLength: 4096,
            description: "nextCursor from an earlier history_search call in this conversation with the same query.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 10,
            description: "Maximum matches to return (1–10, default 5).",
          },
        },
      },
      execute: (input, ctx) => runHistorySearch(input, ctx, deps.blobs),
    },
    {
      name: HISTORY_READ_TOOL,
      scope: "context:read",
      description:
        "Read messages in this conversation, newest first. Read one messageId with offset for large text; for older messages, pass nextCursor or a messageId as before. Optional includeWorkSteps returns captured tool and command steps (no raw reasoning); continue them with workStepsOffset from nextWorkStepsOffset.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          messageId: {
            type: "string",
            minLength: 1,
            maxLength: 512,
            description: "Read a single message in this conversation by its messageId.",
          },
          before: {
            type: "string",
            minLength: 1,
            maxLength: 4096,
            description: "nextCursor or a messageId from this conversation to read older messages before it.",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Character offset into a single message's text (requires messageId).",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            description: "Maximum messages to return (1–20, default 10).",
          },
          includeWorkSteps: {
            type: "boolean",
            description: "Include captured tool and command steps for assistant messages (no raw reasoning).",
          },
          workStepsOffset: {
            type: "integer",
            minimum: 0,
            description:
              "Character offset into a single message's workSteps (requires messageId and includeWorkSteps).",
          },
        },
      },
      execute: (input, ctx) => runHistoryRead(input, ctx, deps.blobs),
    },
  ];

  return {
    name: "history",
    tools: async () => tools,
  };
}
