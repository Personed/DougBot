import type { SearchSort } from "../api/types";

export type { SearchSort };

/** Pure sort options for workspace search route validation (zero runtime imports). */
export const SEARCH_SORTS: readonly SearchSort[] = ["newest", "oldest", "relevance"];
