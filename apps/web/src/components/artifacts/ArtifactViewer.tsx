import type { ArtifactAuthor, ArtifactDetail, ArtifactRef } from "@talos/client";
import { keys } from "@talos/client/boot";
import { isPreviewImage } from "@talos/client/lib/files";
import { filePath } from "@talos/client/lib/message-links";
import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import {
  ArtifactViewerProvider,
  ImageSetContext,
  useArtifactViewer,
  useMaybeArtifactViewer,
  type ViewerItem,
} from "./artifact-viewer-context";
import { fileSaver } from "./fileSaver";

export { ArtifactViewerProvider, fileSaver, useArtifactViewer, useMaybeArtifactViewer, type ViewerItem };

/** Link to an artifact (opens Drive with the viewer). */
export const artifactLink = (origin: string, orgId: string, id: string, version?: number) =>
  `${origin}${filePath(orgId, id, version)}`;

/**
 * Around a message's attachments: a picture among them opens in the viewer with the message's other pictures, in its
 * order, to move through. Read when one opens, from the queries its cards loaded them with (`useArtifact` at the
 * ref's version).
 */
export function ImageSet({ refs, children }: { refs: ArtifactRef[]; children: ReactNode }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const setOf = (id: string) => {
    const set = refs.flatMap((r) => {
      const a = r.deleted ? undefined : qc.getQueryData<ArtifactDetail>(keys.artifact(org.id, r.id, r.version));
      return a?.content.kind === "file" && isPreviewImage(a.content)
        ? [{ id: a.id, version: a.shownVersion < a.version ? a.shownVersion : undefined }]
        : [];
    });
    return set.length > 1 && set.some((i) => i.id === id) ? set : undefined;
  };
  return <ImageSetContext.Provider value={setOf}>{children}</ImageSetContext.Provider>;
}

export function useAuthorName() {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (a: ArtifactAuthor) => dir.authorName({ type: a.type, id: a.id } as Parameters<typeof dir.authorName>[0]);
}
