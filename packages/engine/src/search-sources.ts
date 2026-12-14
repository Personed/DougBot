import type { SearchDocument, SearchKind } from "@talos/adapters";
import type { Database } from "@talos/db";

/**
 * What each kind of source registers for the search index, apart from `search.ts`: the modules that register import
 * the ones search reads, so this one imports no other and is ready whichever of them loads first.
 */

/** Builds the search document of one source, or null when it should not be in the index. */
export type DocumentBuilder = (db: Database, orgId: string, sourceId: string) => Promise<SearchDocument | null>;

export const builders = new Map<SearchKind, DocumentBuilder>();

/** Registers how a kind of source becomes a search document (messages, context items, issues, files). */
export function registerDocumentBuilder(kind: SearchKind, builder: DocumentBuilder) {
  builders.set(kind, builder);
}

/** A kind's sources when the whole index is made again. */
export const extraSources = new Map<SearchKind, (db: Database, orgId: string) => Promise<string[]>>();
export function registerReindexSource(kind: SearchKind, list: (db: Database, orgId: string) => Promise<string[]>) {
  extraSources.set(kind, list);
}
