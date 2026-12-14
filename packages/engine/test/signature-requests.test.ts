import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { writeDocument } from "@talos/live";
import type { ModelRequest } from "@talos/providers";
import {
  createFileArtifact,
  createSignatureToolSource,
  declineSignature,
  documentWithSignature,
  drainOutbox,
  expireSignatureRequest,
  fileBytesOf,
  type LiveDocs,
  postPersonMessage,
  signatureDate,
  signRequest,
  type ToolSource,
  toolKind,
} from "../src";
import { createLiveFile } from "../src/live/create";
import { markdownToPdf } from "../src/pdf";
import { readPdfForTest } from "../src/signatures/pdf-stamp";
import { currentWaits } from "../src/waits";
import { addMember, type Fixture, setup } from "./fixtures";
import { liveDocsFor, personActor } from "./live-fixtures";
import { png } from "./office-fixtures";

// Draw to sign (docs/adr/doug-0171-draw-to-sign.md): an agent asks the person to sign a file, the run waits on the
// Sign card, and their drawing goes on the file as a signed PDF in the conversation.

let f: Fixture;
let docs: LiveDocs;
let source: ToolSource | null = null;
const lazy: ToolSource = { name: "signatures", tools: async (ctx) => (source ? source.tools(ctx) : []) };
/** The file the agent is told to ask about, and where. */
let ask: Record<string, unknown> = {};

const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

const reply = (req: ModelRequest) => {
  const last = lastText(req);
  if (last.includes("The person signed")) return { chunks: ["Assinado, enviei."] };
  if (last.includes("chose not to sign")) return { chunks: ["O que mudo?"] };
  if (last.includes("within a day")) return { chunks: ["Ficou sem assinatura."] };
  if (last.includes("tool_result")) return { chunks: ["ok"] };
  if (last.includes("assinar"))
    return {
      chunks: [],
      toolUses: [
        {
          name: "request_signature",
          input: { why: "Contrato com a Acme.", next: "send it to the client", ...ask },
        },
      ],
    };
  return { chunks: ["ok"] };
};

beforeEach(async () => {
  f = await setup({ reply: reply as never, toolSources: [lazy] });
  docs = liveDocsFor(f, "a");
  source = createSignatureToolSource({ pubsub: f.pubsub, artifacts: f.artifactDeps, live: docs });
});
afterEach(async () => {
  source = null;
  await docs.stop();
  await f.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps, live: docs });

const drawing = () =>
  png(60, 20, (x, y) => [0, 0, 80, Math.abs(y - 10 - Math.round(6 * Math.sin(x / 6))) < 2 ? 255 : 0]);

async function pdfFile(markdown = "# Contrato\n\nTexto.\n\nAssinatura: ________") {
  return createFileArtifact(f.artifactDeps, personActor(f.owner.id), f.org.id, {
    title: "Contrato.pdf",
    name: "Contrato.pdf",
    contentType: "application/pdf",
    bytes: markdownToPdf(markdown, { fonts: "standard" }),
    channelId: f.general.id,
  });
}

async function runOf(body: string, as = f.owner.id) {
  const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, as, f.org.id, f.general.id, { body });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
  if (!run) throw new Error("no run");
  return run;
}

const runNow = async (id: string) => {
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, id));
  if (!run) throw new Error("no run");
  return run;
};

const cardOf = async () => {
  const rows = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id));
  const m = rows.find((r) => (r.meta.actionCard as { kind?: string } | undefined)?.kind === "sign_document");
  return m?.meta.actionCard as { kind: string; forUserId: string; params: Record<string, unknown> } | undefined;
};

const requestOf = async () => {
  const [row] = await f.db.select().from(schema.signatureRequests);
  if (!row) throw new Error("no request");
  return row;
};

const agentReplies = async () =>
  (await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id)))
    .filter((m) => m.authorType === "agent" && !m.meta.notice && !m.meta.actionCard)
    .map((m) => m.body);

const latin1 = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("request_signature", () => {
  test("is a person's own request's: a routine's run is refused, an always-asking agent adds no approval", () => {
    expect(toolKind({ name: "request_signature", scope: "" } as never)).toEqual({ kind: "elsewhere" });
  });

  test("a PDF: the card parks the run; the drawing goes on the page and the run goes on with the signed copy", async () => {
    const file = await pdfFile();
    ask = { file: file.id, page: 1, x: 0.25, y: 0.12, width: 0.35, height: 0.08 };
    const run = await runOf("@dev pode me mandar pra assinar?");
    expect(run.status).toBe("waiting_input");
    expect(await cardOf()).toMatchObject({
      kind: "sign_document",
      forUserId: f.owner.id,
      params: {
        why: "Contrato com a Acme.",
        request: { runId: run.id, state: "waiting", file: { id: file.id, kind: "pdf", title: "Contrato.pdf" } },
      },
    });
    expect((await currentWaits(f.db, await runNow(run.id))).map((w) => w.kind)).toEqual(["signature"]);
    const request = await requestOf();
    expect(request.spot).toEqual({ page: 1, x: 0.25, y: 0.12, width: 0.35, height: 0.08 });
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "signature.request_expired"));
    expect(job?.payload).toEqual({ requestId: request.id });

    // Someone else's request doesn't exist for them.
    const other = await addMember(f.db, f.org.id, "member");
    await expect(
      signRequest(deps(), { orgId: f.org.id, userId: other.id, requestId: request.id, png: drawing() }),
    ).rejects.toThrow("not found");
    // A drawing that isn't a PNG is refused.
    await expect(
      signRequest(deps(), { orgId: f.org.id, userId: f.owner.id, requestId: request.id, png: new Uint8Array(40) }),
    ).rejects.toThrow("PNG");

    const card = await signRequest(deps(), {
      orgId: f.org.id,
      userId: f.owner.id,
      requestId: request.id,
      png: drawing(),
      timeZone: "America/Sao_Paulo",
    });
    expect(card).toMatchObject({ state: "signed", resumed: true, signedFile: { title: "Contrato (assinado)" } });
    await drainOutbox(f.db, f.handlers);
    expect((await runNow(run.id)).status).toBe("done");
    expect(await agentReplies()).toContain("Assinado, enviei.");
    expect((await cardOf())?.params.request).toMatchObject({ state: "signed", resumed: true });

    // The signed copy keeps the original bytes in front, and its page carries the drawing and the name.
    const original = (await fileBytesOf(f.artifactDeps, personActor(f.owner.id), f.org.id, file.id)).bytes;
    const signedId = card.signedFile?.id as string;
    const signed = await fileBytesOf(f.artifactDeps, personActor(f.owner.id), f.org.id, signedId);
    expect(signed.name).toBe("Contrato (assinado).pdf");
    expect(Buffer.from(signed.bytes.subarray(0, original.length)).equals(Buffer.from(original))).toBe(true);
    const page = readPdfForTest(signed.bytes).page(0);
    const contents = page.dict.get("Contents");
    expect(contents?.k === "arr" && contents.v.length).toBe(3);
    const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "signature.signed"));
    expect(audit?.details).toMatchObject({ requestId: request.id, signedFileId: signedId });

    // Answered: signing again is refused, and the day's end finds nothing to end.
    await expect(
      signRequest(deps(), { orgId: f.org.id, userId: f.owner.id, requestId: request.id, png: drawing() }),
    ).rejects.toThrow("already");
    expect(await expireSignatureRequest(deps(), request.id)).toBe(false);
  });

  test("a document: the drawing goes after the block named, in a PDF of it", async () => {
    let lineId = "";
    const doc = await createLiveFile(f.artifactDeps, personActor(f.owner.id), f.org.id, {
      kind: "document",
      title: "Acordo",
      channelId: f.general.id,
      init: (d) => {
        const ids = writeDocument(
          d,
          [
            { type: "paragraph", runs: [{ text: "As partes acordam." }] },
            { type: "paragraph", runs: [{ text: "Assinatura:" }] },
            { type: "paragraph", runs: [{ text: "Testemunhas." }] },
          ],
          null,
        );
        lineId = ids[1] as string;
      },
    });
    ask = { file: doc.id, at: lineId };
    const run = await runOf("@dev quero assinar o acordo");
    expect(run.status).toBe("waiting_input");
    const request = await requestOf();
    expect(request).toMatchObject({ fileKind: "document", at: lineId });
    const card = await signRequest(deps(), {
      orgId: f.org.id,
      userId: f.owner.id,
      requestId: request.id,
      png: drawing(),
    });
    const signed = await fileBytesOf(f.artifactDeps, personActor(f.owner.id), f.org.id, card.signedFile?.id as string);
    const text = latin1(signed.bytes);
    expect(text).toContain("/Subtype /Image");
    expect(text).toContain("/SMask");
    expect(signed.name).toBe("Acordo (assinado).pdf");
  });

  test("a no: the card says so and the agent asks what to change", async () => {
    const file = await pdfFile();
    ask = { file: file.id };
    const run = await runOf("@dev manda pra eu assinar");
    const request = await requestOf();
    // Defaults: the last page, low on the right.
    expect(request.spot).toMatchObject({ page: 1, x: 0.55, y: 0.8 });
    const card = await declineSignature(deps(), { orgId: f.org.id, userId: f.owner.id, requestId: request.id });
    expect(card.state).toBe("declined");
    await drainOutbox(f.db, f.handlers);
    expect((await runNow(run.id)).status).toBe("done");
    expect(await agentReplies()).toContain("O que mudo?");
  });

  test("a day with no answer ends the wait", async () => {
    const file = await pdfFile();
    ask = { file: file.id };
    const run = await runOf("@dev para assinar");
    const request = await requestOf();
    expect(await expireSignatureRequest(deps(), request.id)).toBe(true);
    await drainOutbox(f.db, f.handlers);
    expect((await runNow(run.id)).status).toBe("done");
    expect((await cardOf())?.params.request).toMatchObject({ state: "expired" });
    await expect(
      signRequest(deps(), { orgId: f.org.id, userId: f.owner.id, requestId: request.id, png: drawing() }),
    ).rejects.toThrow("already");
  });

  test("refuses what can't be signed before anyone draws", async () => {
    const sheet = await createLiveFile(f.artifactDeps, personActor(f.owner.id), f.org.id, {
      kind: "spreadsheet",
      title: "Planilha",
      channelId: f.general.id,
    });
    ask = { file: sheet.id };
    await runOf("@dev para assinar a planilha");
    expect(await f.db.select().from(schema.signatureRequests)).toEqual([]);
  });
});

describe("the signature's words and place", () => {
  test("the date in the signer's language and zone", () => {
    const when = new Date("2026-12-11T01:30:00Z");
    expect(signatureDate(when, "pt-BR", "America/Sao_Paulo")).toBe("10/12/2026");
    expect(signatureDate(when, "pt-BR", "Not/AZone")).toBe("11/12/2026");
  });

  test("after the block named, else at the end", () => {
    const blocks = [
      { type: "paragraph" as const, id: "a", runs: [{ text: "A" }] },
      { type: "paragraph" as const, id: "b", runs: [{ text: "B" }] },
    ];
    expect(documentWithSignature(blocks, "a", ["Ana"]).map((b) => b.type)).toEqual([
      "paragraph",
      "image",
      "paragraph",
      "paragraph",
    ]);
    expect(documentWithSignature(blocks, "gone", ["Ana", "11/12/2026"]).at(-3)?.type).toBe("image");
  });
});
