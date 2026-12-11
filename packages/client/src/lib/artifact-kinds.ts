import type { ArtifactKind } from "../api/types";

/**
 * What the Drive filters by, in its order (the server's `sort: "kind"` mirrors it): a block or a poll lives in its
 * conversation (ADR 0113); spreadsheets, presentations and canvases are files like the rest (ADR 0196 §9).
 */
export const ARTIFACT_KINDS: ArtifactKind[] = [
  "document",
  "spreadsheet",
  "slides",
  "canvas",
  "table",
  "diff",
  "diagram",
  "html",
  "file",
];

export const isArtifactKind = (v: unknown): v is ArtifactKind => ARTIFACT_KINDS.includes(v as ArtifactKind);
