import type { PubSub } from "@talos/adapters";
import { and, type Database, type Executor, eq, schema, sql } from "@talos/db";
import { type DocBlock, readBlock, readDocument } from "@talos/live";
import { type ArtifactActor, type ArtifactDeps, createFileArtifact, fileBytesOf, liveFileAccess } from "../artifacts";
import { recordAudit } from "../audit";
import { cardPlace, NO_PERSON_READS } from "../consultations";
import { publishDelivery } from "../delivery";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { publishChannelEvent, publishMessageCreated } from "../events";
import { cutText } from "../format";
import type { LiveDocs } from "../live/docs";
import { documentPdf } from "../live/document-export";
import { insertMessage, messageView } from "../messages";
import type { Notice } from "../notices";
import { notificationSnippet, notify, resolveNotifications } from "../notifications";
import { pngImage } from "../office/pdf-images";
import { requireActiveMembership } from "../organizations";
import { enqueue } from "../outbox";
import { personBehindCall, personLocale } from "../requester";
import { deliverNoticeToRun, resumeRunWithResult } from "../run-resume";
import { bodyCode } from "../run-tools";
import { replyThreadOf } from "../runs";
import { hopOf } from "../setup-tools";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { releaseHeldLine } from "../unmade-claims";
import { pdfPageCount, type SignatureBox, SignPdfError, stampPdf } from "./pdf-stamp";
import { signatureWaitId } from "./wait";

const { agentRuns, artifacts, messages, signatureRequests, users } = schema;

/**
 * Draw to sign (docs/adr/doug-0171-draw-to-sign.md): an agent that finished a file the person has to sign calls
 * `request_signature` instead of telling them to print it. A Sign card goes in the conversation (the `sign_document`
 * action card), the run waits on it (`signature:<id>`), and the person draws their signature in a white box on the
 * card. The server puts it on the file (a PDF: on its page, as an incremental update that keeps the original bytes; a
 * document: after the block the agent named, in a PDF of it), with their name and the date under it, saves the signed
 * PDF in the conversation and the agent goes on with it. Only the person behind the run signs; the drawing is kept
 * nowhere but in the signed copy. A day with no answer ends the wait.
 */

export const REQUEST_SIGNATURE_TOOL = "request_signature";

/** The card's message code (`chat.body.action_sign_document`). */
export const SIGN_DOCUMENT_CARD = "action_sign_document";

/** How long a run waits for a signature before it stops waiting and says so. */
export const SIGNATURE_WAIT_MS = 24 * 3600_000;

/** The job that ends a request still open at its `expires_at`. */
export const SIGNATURE_REQUEST_EXPIRED_JOB = "signature.request_expired";

/** The drawing as the app sends it: a PNG, ink on transparent. */
export const SIGNATURE_LIMITS = { bytes: 2_000_000, side: 4000 } as const;

/** Where a signature goes on a PDF page when the agent named no place: low on the right of its last page. */
export const DEFAULT_SPOT: SignatureBox = { x: 0.55, y: 0.8, width: 0.35, height: 0.08 };

/** How wide a signature is drawn in a document's PDF: a share of the text's width. */
const DOCUMENT_SIGNATURE_WIDTH = 0.32;

export type SignatureState = "waiting" | "signing" | "signed" | "declined" | "expired";

/** `meta.actionCard.params.request` on the Sign card. */
export interface SignatureRequestCard {
  id: string;
  agentId: string;
  runId: string;
  state: Exclude<SignatureState, "signing">;
  file: { id: string; kind: "pdf" | "document"; title: string };
  /** With `signed`: the signed copy, in the conversation's files. */
  signedFile?: { id: string; title: string };
  /** With `signed`: the agent went on with the task (its run, or a new one in the conversation). */
  resumed?: boolean;
  until: string;
  endedAt?: string;
}

export type SignatureRequestRow = typeof signatureRequests.$inferSelect;

export interface SignatureDeps {
  db: Database;
  pubsub?: PubSub;
  artifacts: ArtifactDeps;
  live: LiveDocs;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const fraction = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);

const isPdf = (b: Uint8Array) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

const agentActor = (row: Pick<SignatureRequestRow, "agentId" | "channelId" | "threadId" | "runId">): ArtifactActor => ({
  type: "agent",
  agentId: row.agentId,
  channelId: row.channelId,
  threadId: row.threadId,
  runId: row.runId,
});

/** `request_signature`, for every agent; a run nobody is behind (a routine) is refused by the run policy. */
export function createSignatureToolSource(deps: Omit<SignatureDeps, "db">): ToolSource {
  const tool: ToolDefinition = {
    name: REQUEST_SIGNATURE_TOOL,
    description:
      "When a file you made or changed for the person has to be signed by them (a contract, an agreement, a form, a letter), call this once it's ready instead of telling them to print, sign and scan it. It posts a Sign card in this conversation: they draw their signature in a box and send it, and the server puts it on the file with their name and the date, and saves the signed PDF here. Your run pauses until then and you go on by yourself with what you said in `next` (the signed file's id comes with it). `file`: a PDF or a document of the Drive. On a PDF, say where the signature line is: `page` and the box `x`, `y`, `width`, `height` as fractions of the page as seen (0 to 1, from its top-left corner), right above the line; look at the page first. On a document, `at`: the id of the block the signature goes after (the 'Assinatura' line), else it goes at the end. Only the person you work for signs.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        file: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "The Drive file to sign: a PDF or a document.",
        },
        why: {
          type: "string",
          minLength: 1,
          maxLength: 300,
          description:
            "One short line on the card, in the person's language: what they sign ('Contrato de prestação de serviços com a Acme.').",
        },
        next: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description:
            "What you'll do once it's signed, in your words (send it to someone, file it): you read it again when you go on.",
        },
        at: { type: "string", maxLength: 80, description: "A document: the block id the signature goes after." },
        page: { type: "integer", minimum: 1, description: "A PDF: the page, from 1 (default: the last)." },
        x: {
          type: "number",
          minimum: 0,
          maximum: 1,
          description: "A PDF: the box's left edge, a fraction of the width.",
        },
        y: {
          type: "number",
          minimum: 0,
          maximum: 1,
          description: "A PDF: the box's top edge, a fraction of the height.",
        },
        width: { type: "number", minimum: 0.05, maximum: 1, description: "A PDF: the box's width (about 0.3)." },
        height: { type: "number", minimum: 0.02, maximum: 0.5, description: "A PDF: the box's height (about 0.07)." },
      },
      required: ["file", "why", "next"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Ask for a signature" }),
    async execute(input, ctx) {
      try {
        return await requestSignature({ ...deps, db: ctx.db }, ctx, input);
      } catch (error) {
        return { content: `Failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  };
  return { name: "signatures", tools: async () => [tool] };
}

/** The file to sign as the agent reads it: a PDF (with its pages) or a document, else why not. */
async function fileToSign(
  deps: SignatureDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
): Promise<{ kind: "pdf"; title: string; pages: number } | { kind: "document"; title: string }> {
  const live = await liveFileAccess(deps.artifacts, actor, orgId, fileId);
  if (live) {
    if (live.kind !== "document") {
      throw new ValidationError(
        `This file is a ${live.kind}: only a PDF or a document can be signed. Make the document (or export it as PDF) first.`,
      );
    }
    return { kind: "document", title: live.artifact.title };
  }
  const file = await fileBytesOf(deps.artifacts, actor, orgId, fileId);
  if (!isPdf(file.bytes)) {
    throw new ValidationError(
      `"${file.name}" isn't a PDF or a document. Turn it into one first (a document with create_artifact, or a PDF), then ask again.`,
    );
  }
  let pages: number | null;
  try {
    pages = pdfPageCount(file.bytes);
    // A trial run on the real file: what can't be signed is said now, not when the person already drew.
    stampPdf(file.bytes, { image: BLANK, box: DEFAULT_SPOT });
  } catch (e) {
    if (e instanceof SignPdfError && e.code === "encrypted") {
      throw new ValidationError(
        "This PDF is locked with a password, so nothing can be written on it. Ask the person for a copy without the password.",
      );
    }
    pages = null;
  }
  if (!pages) throw new ValidationError("This PDF can't be read well enough to sign. Ask the person for another copy.");
  const [row] = await deps.db
    .select({ title: artifacts.title })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, fileId)));
  return { kind: "pdf", title: row?.title || file.name, pages };
}

/** A 1×1 transparent picture: what the trial stamp draws. */
const BLANK = {
  width: 1,
  height: 1,
  dict: "/ColorSpace /DeviceGray /BitsPerComponent 8",
  data: new Uint8Array([0]),
  turn: 0 as const,
};

async function requestSignature(
  deps: SignatureDeps,
  ctx: ToolContext,
  input: Record<string, unknown>,
): Promise<ToolOutput> {
  const forUserId = await personBehindCall(ctx);
  if (!forUserId) {
    return {
      content:
        "Only the person you work for can sign, and nobody is behind this run (a routine or another agent). Say in one line that the file is ready to sign.",
      isError: true,
    };
  }
  const why = cutText(str(input.why), 300);
  const next = cutText(str(input.next), 500);
  const fileId = str(input.file);
  if (!why || !next || !fileId) return { content: "Give `file`, `why` and `next`.", isError: true };
  const actor: ArtifactActor = {
    type: "agent",
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
    runId: ctx.runId,
  };
  const file = await fileToSign(deps, actor, ctx.orgId, fileId);
  let spot: SignatureRequestRow["spot"] = null;
  let at: string | null = null;
  if (file.kind === "pdf") {
    const page = typeof input.page === "number" ? Math.trunc(input.page) : file.pages;
    if (page < 1 || page > file.pages) {
      return { content: `This PDF has ${file.pages} pages: give a page from 1 to ${file.pages}.`, isError: true };
    }
    const box = {
      x: fraction(input.x) ?? DEFAULT_SPOT.x,
      y: fraction(input.y) ?? DEFAULT_SPOT.y,
      width: fraction(input.width) ?? DEFAULT_SPOT.width,
      height: fraction(input.height) ?? DEFAULT_SPOT.height,
    };
    if (box.x + box.width > 1.001 || box.y + box.height > 1.001) {
      return { content: "The box goes past the page: x + width and y + height stay within 1.", isError: true };
    }
    spot = { page, ...box };
  } else if (str(input.at)) {
    at = str(input.at);
    const { doc } = await deps.live.read(ctx.orgId, fileId);
    try {
      if (!readBlock(doc, at)) {
        return { content: `The document has no block ${at}: read it again and give a block id.`, isError: true };
      }
    } finally {
      doc.destroy();
    }
  }
  // Asked again while it still waits on the same file (a person wrote meanwhile): that one is waited on, no new card.
  const [open] = await ctx.db
    .select({ id: signatureRequests.id })
    .from(signatureRequests)
    .where(
      and(
        eq(signatureRequests.orgId, ctx.orgId),
        eq(signatureRequests.runId, ctx.runId),
        eq(signatureRequests.fileId, fileId),
        eq(signatureRequests.state, "waiting"),
      ),
    )
    .limit(1);
  if (open) {
    return {
      content: "This is the same request to sign that is still open: waiting for it.",
      data: { pause: { kind: "signature", id: signatureWaitId(open.id) } },
    };
  }
  const place = await cardPlace(ctx);
  if (!place) return { content: NO_PERSON_READS, isError: true };
  const id = Bun.randomUUIDv7();
  const until = new Date(Date.now() + SIGNATURE_WAIT_MS);
  const request: SignatureRequestCard = {
    id,
    agentId: ctx.agentId,
    runId: ctx.runId,
    state: "waiting",
    file: { id: fileId, kind: file.kind, title: file.title },
    until: until.toISOString(),
  };
  const [row] = await ctx.db
    .insert(signatureRequests)
    .values({
      id,
      orgId: ctx.orgId,
      agentId: ctx.agentId,
      runId: ctx.runId,
      channelId: place.channelId,
      threadId: place.threadId,
      requestedForUserId: forUserId,
      fileId,
      fileKind: file.kind,
      fileTitle: file.title,
      spot,
      at,
      why,
      nextStep: next,
      expiresAt: until,
    })
    .returning();
  const message = await insertMessage(ctx.db, {
    orgId: ctx.orgId,
    ...place,
    author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: await hopOf(ctx) },
    body: `Sign ${file.title}: ${why}`,
    meta: {
      ...bodyCode(SIGN_DOCUMENT_CARD, { name: file.title }),
      actionCard: { kind: "sign_document", forUserId, params: { why, request } },
    },
  });
  await ctx.db
    .update(signatureRequests)
    .set({ messageId: message.id })
    .where(and(eq(signatureRequests.orgId, ctx.orgId), eq(signatureRequests.id, id)));
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message)).catch(() => undefined);
  if (row) await notifySigner(deps, { ...row, messageId: message.id }).catch(() => undefined);
  await recordAudit(ctx.db, {
    orgId: ctx.orgId,
    actor: { type: "agent", id: ctx.agentId },
    action: "signature.requested",
    target: { type: "artifact", id: fileId },
    details: { requestId: id, requestedFor: forUserId, kind: file.kind },
  });
  await enqueue(ctx.db, {
    orgId: ctx.orgId,
    kind: SIGNATURE_REQUEST_EXPIRED_JOB,
    payload: { requestId: id },
    dedupeKey: `${SIGNATURE_REQUEST_EXPIRED_JOB}:${id}`,
    runAt: until,
  });
  return {
    content:
      "Posted the Sign card: the person draws their signature on it. You wait here and go on by yourself once it's signed, with the signed PDF. Don't ask them to sign in words too.",
    data: { pause: { kind: "signature", id: signatureWaitId(id) }, actionCard: { messageId: message.id } },
  };
}

const groupKey = (requestId: string) => `signature_request:${requestId}`;

/**
 * The signer's "Waiting for you" and a push: a question of the agent's (`agent_question`), since a signature is an
 * answer only they give, opening the card.
 */
async function notifySigner(deps: Pick<SignatureDeps, "db" | "pubsub">, r: SignatureRequestRow) {
  if (!r.requestedForUserId) return;
  await notify(
    { db: deps.db, pubsub: deps.pubsub },
    {
      orgId: r.orgId,
      userIds: [r.requestedForUserId],
      kind: "agent_question",
      groupKey: groupKey(r.id),
      waiting: true,
      actor: { type: "agent", id: r.agentId },
      source: {
        channelId: r.channelId,
        ...(r.threadId ? { threadId: r.threadId } : {}),
        ...(r.messageId ? { messageId: r.messageId } : {}),
        agentId: r.agentId,
        runId: r.runId,
      },
      latest: { title: r.fileTitle, text: notificationSnippet(r.why) },
    },
  );
}

/** The card's `request` with `patch` applied, and the apps told (`action_card.updated`). */
async function updateCard(
  deps: Pick<SignatureDeps, "db" | "pubsub">,
  row: SignatureRequestRow,
  patch: Partial<SignatureRequestCard>,
) {
  if (!row.messageId) return;
  const [updated] = await deps.db
    .update(messages)
    .set({
      meta: sql`jsonb_set(${messages.meta}, '{actionCard,params,request}', coalesce(${messages.meta}->'actionCard'->'params'->'request', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
    })
    .where(
      and(
        eq(messages.orgId, row.orgId),
        eq(messages.id, row.messageId),
        sql`${messages.meta}->'actionCard'->>'kind' = 'sign_document'`,
      ),
    )
    .returning({ meta: messages.meta, threadId: messages.threadId });
  const card = updated?.meta?.actionCard as Record<string, unknown> | undefined;
  if (!card) return;
  await publishChannelEvent(deps.pubsub, {
    type: "action_card.updated",
    channelId: row.channelId,
    threadId: updated?.threadId ?? null,
    messageId: row.messageId,
    card,
  });
  await releaseHeldLine(deps, row.orgId, row.messageId);
}

/** The request moves from `from` to `to` once: the row as it is now, or null when it had already moved on. */
async function claim(db: Executor, id: string, from: SignatureState, to: SignatureState, signedFileId?: string) {
  const ended = to === "signing" || to === "waiting" ? {} : { endedAt: new Date() };
  const [row] = await db
    .update(signatureRequests)
    .set({ state: to, ...ended, ...(signedFileId ? { signedFileId } : {}) })
    .where(and(eq(signatureRequests.id, id), eq(signatureRequests.state, from)))
    .returning();
  return row ?? null;
}

/** What the agent was asked, read from its run's trigger: what it goes on with. */
async function askedFor(db: Executor, row: SignatureRequestRow) {
  const [run] = await db
    .select({ triggerMessageId: agentRuns.triggerMessageId })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, row.orgId), eq(agentRuns.id, row.runId)));
  if (!run?.triggerMessageId) return "";
  const [m] = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.orgId, row.orgId), eq(messages.id, run.triggerMessageId)));
  return m?.body ? cutText(m.body, 600) : "";
}

/**
 * The agent hears how it ended: the run still waiting on it resumes with `now`; a run that stopped waiting (a person
 * wrote meanwhile) or ended gets `later` as a notice in its conversation. A canceled run stays stopped. True when the
 * agent goes on.
 */
async function tellAgent(
  deps: Pick<SignatureDeps, "db" | "pubsub">,
  row: SignatureRequestRow,
  now: string,
  later: string,
) {
  const from = "Your request for a signature";
  const resumed = await resumeRunWithResult(deps.db, {
    runId: row.runId,
    waitId: signatureWaitId(row.id),
    result: { content: now },
    late: { kind: "wait_result", from, text: later },
    pubsub: deps.pubsub,
  });
  if (resumed) return true;
  const [run] = await deps.db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, row.orgId), eq(agentRuns.id, row.runId)));
  if (!run || run.status === "canceled") return false;
  const notice: Notice = { kind: "wait_result", from, text: later, refs: { waitId: signatureWaitId(row.id) } };
  const delivered = await deps.db.transaction((tx) => deliverNoticeToRun(tx, run, notice));
  await publishDelivery(deps.pubsub, delivered).catch(() => undefined);
  return true;
}

/** A request the person may answer: theirs, in their workspace, still open. Anyone else's doesn't exist for them. */
async function openRequestOf(db: Database, orgId: string, userId: string, requestId: string) {
  await requireActiveMembership(db, userId, orgId);
  const [row] = await db
    .select()
    .from(signatureRequests)
    .where(and(eq(signatureRequests.orgId, orgId), eq(signatureRequests.id, requestId)));
  if (!row || row.requestedForUserId !== userId) throw new NotFoundError("Signature request not found");
  if (row.state !== "waiting" || row.expiresAt.getTime() <= Date.now()) {
    throw new ConflictError("This request was already answered or ended", "signature.closed");
  }
  return row;
}

/** The drawing as a PDF picture, or why not. */
export function signatureImage(png: Uint8Array) {
  const isPng = png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
  if (!isPng || png.byteLength > SIGNATURE_LIMITS.bytes) {
    throw new ValidationError("The signature must be a PNG drawing of at most 2 MB", "signature.bad_drawing");
  }
  const image = pngImage(png);
  if (!image || image.width > SIGNATURE_LIMITS.side || image.height > SIGNATURE_LIMITS.side) {
    throw new ValidationError("The signature drawing can't be read", "signature.bad_drawing");
  }
  return image;
}

const SIGNED_WORD: Record<string, string> = { pt: "assinado", es: "firmado", fr: "signé", it: "firmato" };

/** The signed copy's name: the file's own with the word for "signed" in the signer's language. */
function signedName(title: string, locale: string) {
  const word = SIGNED_WORD[locale.slice(0, 2)] ?? "signed";
  const base =
    title
      .replace(/\.pdf$/i, "")
      .replace(/\s+/g, " ")
      .trim() || "document";
  return { title: `${base} (${word})`, name: `${base} (${word}).pdf` };
}

/** The date under the signature, in the signer's language and time zone (an unknown zone: UTC). */
export function signatureDate(when: Date, locale: string, timeZone?: string | null) {
  const zone = (() => {
    try {
      return timeZone ? new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone : "UTC";
    } catch {
      return "UTC";
    }
  })();
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: zone }).format(
    when,
  );
}

/** A document's blocks with the signature after `at` (none, or gone: at the end), its name and date under it. */
export function documentWithSignature(blocks: readonly DocBlock[], at: string | null, caption: string[]): DocBlock[] {
  const signature: DocBlock[] = [
    { type: "image", asset: SIGNATURE_ASSET, alt: caption[0] ?? "", width: DOCUMENT_SIGNATURE_WIDTH },
    ...caption.map((text): DocBlock => ({ type: "paragraph", runs: [{ text }] })),
  ];
  const index = at ? blocks.findIndex((b) => b.id === at) : -1;
  const out = [...blocks];
  out.splice(index >= 0 ? index + 1 : out.length, 0, ...signature);
  return out;
}

/** The address a document's PDF knows the drawing by (never one of the file's own pictures). */
const SIGNATURE_ASSET = "signature";

/**
 * The person signs: their drawing goes on the file, the signed PDF is saved in the conversation, the card says so and
 * the agent goes on with it. Only the person it was asked of, while it is open. Returns the card as it is now.
 */
export async function signRequest(
  deps: SignatureDeps,
  input: { orgId: string; userId: string; requestId: string; png: Uint8Array; timeZone?: string | null },
): Promise<SignatureRequestCard> {
  const row = await openRequestOf(deps.db, input.orgId, input.userId, input.requestId);
  const image = signatureImage(input.png);
  // Held while the file is written: a second tap, or the request ending meanwhile, finds it taken.
  const held = await claim(deps.db, row.id, "waiting", "signing");
  if (!held) throw new ConflictError("This request was already answered or ended", "signature.closed");
  let signed: { id: string; title: string; sha256: string };
  try {
    const [person] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, input.userId));
    const locale = await personLocale(deps.db, input.userId);
    const caption = [person?.name?.trim() || "", signatureDate(new Date(), locale, input.timeZone)].filter(Boolean);
    const actor = agentActor(row);
    let bytes: Uint8Array;
    if (row.fileKind === "pdf") {
      const file = await fileBytesOf(deps.artifacts, actor, row.orgId, row.fileId);
      bytes = stampPdf(file.bytes, { image, box: row.spot ?? DEFAULT_SPOT, page: row.spot?.page, caption });
    } else {
      const access = await liveFileAccess(deps.artifacts, actor, row.orgId, row.fileId);
      if (access?.kind !== "document")
        throw new ConflictError("The document isn't there anymore", "signature.file_gone");
      const { doc } = await deps.live.read(row.orgId, row.fileId);
      let blocks: DocBlock[];
      try {
        blocks = readDocument(doc);
      } finally {
        doc.destroy();
      }
      bytes = await documentPdf(
        deps.artifacts,
        { orgId: row.orgId, id: row.fileId, title: access.artifact.title },
        documentWithSignature(blocks, row.at, caption),
        new Map([[`asset:${SIGNATURE_ASSET}`, { image, width: DOCUMENT_SIGNATURE_WIDTH }]]),
      );
    }
    const names = signedName(row.fileTitle, locale);
    const made = await createFileArtifact(deps.artifacts, actor, row.orgId, {
      title: names.title,
      name: names.name,
      contentType: "application/pdf",
      bytes,
      channelId: row.channelId,
      threadId: row.threadId,
    });
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    signed = { id: made.id, title: names.title, sha256 };
  } catch (error) {
    await claim(deps.db, row.id, "signing", "waiting");
    if (error instanceof SignPdfError) {
      throw new ConflictError("The file can't be signed anymore", "signature.file_unreadable");
    }
    if (error instanceof NotFoundError || (error instanceof Error && error.name === "ForbiddenError")) {
      throw new ConflictError("The file isn't there anymore", "signature.file_gone");
    }
    throw error;
  }
  const done = (await claim(deps.db, row.id, "signing", "signed", signed.id)) ?? { ...row, state: "signed" };
  await recordAudit(deps.db, {
    orgId: row.orgId,
    actor: { type: "person", id: input.userId },
    action: "signature.signed",
    target: { type: "artifact", id: row.fileId },
    details: { requestId: row.id, signedFileId: signed.id, sha256: signed.sha256, kind: row.fileKind },
  });
  const task = await askedFor(deps.db, row);
  const what = `The person signed "${row.fileTitle}". The signed PDF is file ${signed.id} ("${signed.title}"), saved in this conversation`;
  const resumed = await tellAgent(
    deps,
    row,
    `${what}. Carry on with the task: ${row.nextStep}`,
    `${what}. You were waiting on it to: ${row.nextStep}${task ? `\nWhat you were asked: «${task}»` : ""}\nCarry on with it now, without asking the person again.`,
  ).catch(() => false);
  const card: Partial<SignatureRequestCard> = {
    state: "signed",
    signedFile: { id: signed.id, title: signed.title },
    resumed,
    endedAt: (done.endedAt ?? new Date()).toISOString(),
  };
  await updateCard(deps, done, card);
  await resolveNotifications(deps, row.orgId, { groupKey: groupKey(row.id) }).catch(() => 0);
  return cardOf(row, card);
}

/** The person won't sign (now): the card says so and the agent asks what they want changed. */
export async function declineSignature(
  deps: Pick<SignatureDeps, "db" | "pubsub">,
  input: { orgId: string; userId: string; requestId: string },
): Promise<SignatureRequestCard> {
  await openRequestOf(deps.db, input.orgId, input.userId, input.requestId);
  const row = await claim(deps.db, input.requestId, "waiting", "declined");
  if (!row) throw new ConflictError("This request was already answered or ended", "signature.closed");
  await recordAudit(deps.db, {
    orgId: row.orgId,
    actor: { type: "person", id: input.userId },
    action: "signature.declined",
    target: { type: "artifact", id: row.fileId },
    details: { requestId: row.id },
  });
  const text = `The person chose not to sign "${row.fileTitle}" now. Ask in one line whether something in it should change; don't ask them to sign again unless they say so.`;
  await tellAgent(deps, row, text, text).catch(() => false);
  const patch: Partial<SignatureRequestCard> = {
    state: "declined",
    endedAt: (row.endedAt ?? new Date()).toISOString(),
  };
  await updateCard(deps, row, patch);
  await resolveNotifications(deps, row.orgId, { groupKey: groupKey(row.id) }).catch(() => 0);
  return cardOf(row, patch);
}

/** A day went by: a request still open ends, its card says so, and a run still waiting on it stops waiting. */
export async function expireSignatureRequest(
  deps: Pick<SignatureDeps, "db" | "pubsub">,
  requestId: string,
): Promise<boolean> {
  // A request still held for signing a day on was left there by a process that stopped mid-way: it ends too.
  const row =
    (await claim(deps.db, requestId, "waiting", "expired")) ?? (await claim(deps.db, requestId, "signing", "expired"));
  if (!row) return false;
  await resumeRunWithResult(deps.db, {
    runId: row.runId,
    waitId: signatureWaitId(row.id),
    result: {
      content: `Nobody signed "${row.fileTitle}" within a day, so you stopped waiting. Tell the person in one line that they can ask you for the Sign card again.`,
    },
    waitingOnly: true,
  });
  await updateCard(deps, row, { state: "expired", endedAt: (row.endedAt ?? new Date()).toISOString() });
  await resolveNotifications(deps, row.orgId, { groupKey: groupKey(row.id) }).catch(() => 0);
  return true;
}

function cardOf(row: SignatureRequestRow, patch: Partial<SignatureRequestCard>): SignatureRequestCard {
  return {
    id: row.id,
    agentId: row.agentId,
    runId: row.runId,
    state: "waiting",
    file: { id: row.fileId, kind: row.fileKind === "pdf" ? "pdf" : "document", title: row.fileTitle },
    until: row.expiresAt.toISOString(),
    ...patch,
  };
}
