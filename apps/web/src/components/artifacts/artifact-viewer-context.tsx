import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createContext, lazy, type ReactNode, Suspense, useCallback, useContext, useMemo, useState } from "react";
import { useOrg } from "@/components/org-context";

const LazyArtifactViewer = lazy(() => import("./ArtifactViewerModal").then((m) => ({ default: m.ArtifactViewer })));

/** An artifact at a version (the latest when left out). */
export interface ViewerItem {
  id: string;
  version?: number | undefined;
}

interface ViewerTarget extends ViewerItem {
  /** The pictures of the message it opened from, in its order, to move through. */
  set?: ViewerItem[] | undefined;
  /** The one it opened on: moving through `set` keeps the same dialog, only its picture changes. */
  key: string;
  /** A picture opens with its details beside it (Mídia, where people work the picture), else behind its ⓘ. */
  details?: boolean | undefined;
}

/** How a file opens: `details` puts a picture's details beside it from the start. */
export interface ViewerOptions {
  details?: boolean;
}

const ViewerContext = createContext<{
  open: (id: string, version?: number, set?: ViewerItem[], options?: ViewerOptions) => void;
  close: () => void;
} | null>(null);

/** The pictures `ImageSet` opens a picture of its message with (two or more), or none. */
export const ImageSetContext = createContext<((id: string) => ViewerItem[] | undefined) | null>(null);

/**
 * Opens artifacts in the side panel from anywhere in the workspace (chat cards, Drive) without importing `activity` or
 * `plan-usage` into initial `org.$orgId` shell chunks.
 */
export function ArtifactViewerProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<ViewerTarget | null>(null);
  const { org } = useOrg();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const orgId = org.id;
  const open = useCallback(
    (id: string, version?: number, set?: ViewerItem[], options?: ViewerOptions) => {
      // A spreadsheet, a presentation or a canvas opens on its own page (ADR 0196 §9), not in the viewer.
      void import("@/components/live/open").then(({ knownLive, openLivePage }) => {
        if (knownLive(qc, orgId, id)) openLivePage(navigate, orgId, id, { version });
        else setTarget({ id, version, set, key: id, details: options?.details });
      });
    },
    [qc, orgId, navigate],
  );
  const close = useCallback(() => setTarget(null), []);
  const value = useMemo(() => ({ open, close }), [open, close]);
  return (
    <ViewerContext.Provider value={value}>
      {children}
      {target && (
        <Suspense fallback={null}>
          <LazyArtifactViewer
            key={target.key}
            id={target.id}
            version={target.version}
            set={target.set}
            details={target.details}
            onVersion={(version) => setTarget({ ...target, version })}
            onMove={(item) => setTarget({ ...target, id: item.id, version: item.version })}
            onClose={close}
          />
        </Suspense>
      )}
    </ViewerContext.Provider>
  );
}

export function useArtifactViewer() {
  const value = useContext(ViewerContext);
  const setOf = useContext(ImageSetContext);
  if (!value) throw new Error("useArtifactViewer must be used inside ArtifactViewerProvider");
  return setOf
    ? {
        ...value,
        open: (id: string, version?: number, set?: ViewerItem[], options?: ViewerOptions) =>
          value.open(id, version, set ?? setOf(id), options),
      }
    : value;
}

/** The viewer where there is one; a text with no viewer around it (a page of its own) opens the Drive instead. */
export const useMaybeArtifactViewer = () => useContext(ViewerContext);
