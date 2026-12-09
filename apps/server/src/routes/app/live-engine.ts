import type { ArtifactActor, ArtifactView } from "@dougbot/engine/artifacts";
import type { LiveDeps } from "@dougbot/engine/live/docs";

/**
 * Engine functions the live files' routes call that come with parts of their own: reading uploaded Office files and
 * exporting live ones (ADR 0198). Each is loaded when a request needs it, so a server that never opens one neither
 * parses nor keeps the Office/Yjs implementation resident.
 */
type AskAgentAbout = typeof import("@dougbot/engine/live/ask").askAgentAbout;

export const askAgentAbout: AskAgentAbout = async (...args) =>
  (await import("@dougbot/engine/live/ask")).askAgentAbout(...args);

/** What a live file downloads as (ADR 0198). */
export type LiveExportFormat = "xlsx" | "csv" | "pptx" | "pdf";

const person = (userId: string) => ({ type: "person" as const, userId });

/** An uploaded Office file as the apps draw it: a workbook, a deck or a document's HTML (ADR 0198). */
export function officePreview(deps: LiveDeps, userId: string, orgId: string, fileId: string, version?: number) {
  return import("@dougbot/engine/live/office").then((m) =>
    m.officePreview(deps, person(userId), orgId, fileId, version),
  );
}

/** A new live file (or document) made from an uploaded Office file, beside it (ADR 0198). */
export function openAsLive(deps: LiveDeps, userId: string, orgId: string, fileId: string) {
  return import("@dougbot/engine/live/office").then((m) => m.openAsLive(deps, person(userId), orgId, fileId));
}

/** A live file as it stands now, as an Office file, a CSV or a PDF (ADR 0198). */
export function exportLive(deps: LiveDeps, userId: string, orgId: string, fileId: string, format: LiveExportFormat) {
  return import("@dougbot/engine/live/office").then((m) => m.exportLive(deps, person(userId), orgId, fileId, format));
}

/** Whether this server's engine reads and writes Office files (tests of them wait for it). */
export const readsOffice = () => true;

/** Whether it writes live files' exports itself; without it `artifactFile` makes what it can of them. */
export const exportsLive = () => true;

export type { ArtifactActor, ArtifactView };
