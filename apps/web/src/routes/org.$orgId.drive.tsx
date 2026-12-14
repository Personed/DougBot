import type { ArtifactKind } from "@talos/client";
import { ARTIFACT_KINDS } from "@talos/client/lib/artifact-kinds";
import {
  DRIVE_GROUPS,
  DRIVE_SORTS,
  type DriveGroup,
  type DriveSort,
  type DriveWho,
} from "@talos/client/lib/drive-constants";
import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { openSearch } from "@/lib/open-param";
import { DrivePage, type DriveSearchState } from "@/pages/DrivePage";

const isDriveGroup = (v: unknown): v is DriveGroup =>
  typeof v === "string" && (DRIVE_GROUPS as readonly string[]).includes(v);
const isDriveSort = (v: unknown): v is DriveSort =>
  typeof v === "string" && (DRIVE_SORTS as readonly string[]).includes(v);
const isDriveWho = (v: unknown): v is DriveWho => v === "agents" || v === "people" || v === "all";
const isArtifactKind = (v: string): v is ArtifactKind => (ARTIFACT_KINDS as readonly string[]).includes(v);

export interface DriveRouteSearch {
  artifact?: string;
  v?: number;
  open?: string | number;
  folder?: string;
  q?: string;
  who?: DriveWho;
  kind?: string;
  sort?: DriveSort;
  group?: DriveGroup;
  trash?: boolean;
}

/**
 * Drive: every artifact the viewer can see. `?artifact=…&v=…` opens one (shared links); `?open=…` its details;
 * `?folder=…` the folder open (docs/adr/doug-0036-drive-folders.md).
 */
export const Route = createFileRoute("/org/$orgId/drive")({
  validateSearch: (search: Record<string, unknown>): DriveRouteSearch => ({
    ...openSearch(search),
    artifact: typeof search.artifact === "string" ? search.artifact : undefined,
    v: typeof search.v === "number" && search.v > 0 ? search.v : undefined,
    folder: typeof search.folder === "string" && search.folder ? search.folder : undefined,
    q: typeof search.q === "string" && search.q ? search.q : undefined,
    who: isDriveWho(search.who) && search.who !== "all" ? search.who : undefined,
    kind:
      typeof search.kind === "string" && search.kind
        ? search.kind.split(",").filter(isArtifactKind).join(",") || undefined
        : undefined,
    sort: isDriveSort(search.sort) && search.sort !== "recent" ? search.sort : undefined,
    group: isDriveGroup(search.group) && search.group !== "date" ? search.group : undefined,
    trash: search.trash === true || search.trash === "true" ? true : undefined,
  }),
  component: function Page() {
    const { artifact, v, folder, q, who, kind, sort, group, trash } = Route.useSearch();
    const navigate = Route.useNavigate();
    const kinds = kind ? kind.split(",").filter(isArtifactKind) : undefined;
    return (
      <Main>
        <DrivePage
          open={artifact ? { id: artifact, version: v } : undefined}
          folderId={folder ?? null}
          onFolder={(id) => void navigate({ search: (s) => ({ ...s, folder: id ?? undefined }) })}
          urlSearch={{ q, who, kinds, sort, group, trash }}
          onSearchChange={(next: Partial<DriveSearchState>) =>
            void navigate({
              replace: true,
              search: (s) => ({
                ...s,
                ...("q" in next ? { q: next.q || undefined } : {}),
                ...("who" in next ? { who: next.who && next.who !== "all" ? next.who : undefined } : {}),
                ...("kinds" in next ? { kind: next.kinds?.length ? next.kinds.join(",") : undefined } : {}),
                ...("sort" in next ? { sort: next.sort && next.sort !== "recent" ? next.sort : undefined } : {}),
                ...("group" in next ? { group: next.group && next.group !== "date" ? next.group : undefined } : {}),
                ...("trash" in next ? { trash: next.trash ? true : undefined } : {}),
              }),
            })
          }
        />
      </Main>
    );
  },
});
