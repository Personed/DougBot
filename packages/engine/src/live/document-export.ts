import { and, eq, schema } from "@talos/db";
import { type DocBlock, documentToMarkdown, readDocument } from "@talos/live";
import type * as Y from "yjs";
import type { ArtifactDeps, ArtifactFileFormat, LiveExport } from "../artifacts";
import { UUID } from "../authority";
import { ValidationError } from "../errors";
import { writeDocx } from "../office/docx-write";
import { pdfImage } from "../office/pdf-images";
import { markdownToPdf, type PdfPicture } from "../pdf";
import { rasterPicture } from "./svg";

/**
 * What a document downloads as (ADR 0200): a Word file (its own writer, pictures included; the default), Markdown or a
 * PDF (the Drive's Markdown PDF, pictures included since a drawn signature goes in one: docs/adr/doug-0171-draw-to-sign.md). The Drive's downloads and `exportLive` both write it here, so a
 * document downloads the same whether a process holds it or not.
 */

/** A live file's picture by its id, for an export the caller already let through. */
export async function liveAssetBytes(deps: ArtifactDeps, orgId: string, fileId: string, assetId: string) {
  if (!UUID.test(assetId)) return null;
  const [row] = await deps.db
    .select()
    .from(schema.liveAssets)
    .where(
      and(
        eq(schema.liveAssets.orgId, orgId),
        eq(schema.liveAssets.artifactId, fileId),
        eq(schema.liveAssets.id, assetId),
      ),
    );
  if (!row) return null;
  const store = await deps.blobs.forConfig(orgId, row.storageConfigId).catch(() => null);
  const object = await store?.get(row.blobKey).catch(() => null);
  if (!object) return null;
  // Word, PowerPoint and our PDFs take PNG and JPEG: an SVG goes as a PNG when the server can draw one, else not.
  const picture = await rasterPicture({ bytes: object.body, contentType: row.contentType });
  return picture ? { bytes: picture.bytes, type: picture.contentType } : null;
}

const TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown; charset=utf-8",
  pdf: "application/pdf",
} as const;

/** A document written out as `format` (null: Word), or `artifact.format_unavailable`. */
export async function documentExport(
  deps: ArtifactDeps,
  file: { orgId: string; id: string; title: string },
  doc: Y.Doc,
  format: ArtifactFileFormat | null,
): Promise<LiveExport> {
  const blocks = readDocument(doc);
  if (format === "md") {
    // The title first, as the page shows it (a document's title is the file's own, not in its body).
    const text = `# ${file.title.replace(/\s+/g, " ").trim()}\n\n${documentToMarkdown(blocks)}`;
    return { body: new TextEncoder().encode(text), contentType: TYPES.md, ext: "md" };
  }
  if (format === "pdf") return { body: await documentPdf(deps, file, blocks), contentType: TYPES.pdf, ext: "pdf" };
  if (format === null || format === "docx") {
    const media = (asset: string) => liveAssetBytes(deps, file.orgId, file.id, asset);
    return { body: await writeDocx(blocks, { title: file.title, media }), contentType: TYPES.docx, ext: "docx" };
  }
  throw new ValidationError(
    `${format.toUpperCase()} export is not available for this file`,
    "artifact.format_unavailable",
  );
}

/** Pictures of the blocks (top level and quoted), each once: what the PDF draws. */
function picturesOf(blocks: readonly DocBlock[], out = new Map<string, number | undefined>()) {
  for (const b of blocks) {
    if (b.type === "image") out.set(b.asset, b.width);
    else if (b.type === "blockquote") picturesOf(b.blocks, out);
  }
  return out;
}

/**
 * A document's blocks as a PDF, its pictures drawn (PNG and JPEG; an SVG as a PNG when the server draws one), plus
 * `extra` pictures by address (`asset:<name>` in an image block): a drawn signature that isn't one of the file's.
 */
export async function documentPdf(
  deps: ArtifactDeps,
  file: { orgId: string; id: string; title: string },
  blocks: readonly DocBlock[],
  extra?: ReadonlyMap<string, PdfPicture>,
): Promise<Uint8Array> {
  const pictures = new Map<string, PdfPicture>();
  for (const [asset, width] of picturesOf(blocks)) {
    const address = `asset:${asset}`;
    const given = extra?.get(address);
    if (given) continue;
    const got = await liveAssetBytes(deps, file.orgId, file.id, asset).catch(() => null);
    const image = got ? pdfImage(got.bytes) : null;
    if (image) pictures.set(address, { image, ...(width ? { width } : {}) });
  }
  for (const [address, picture] of extra ?? []) pictures.set(address, picture);
  return markdownToPdf(documentToMarkdown(blocks), { title: file.title, pictures });
}
