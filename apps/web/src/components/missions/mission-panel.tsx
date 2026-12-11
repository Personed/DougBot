import type { MissionFileName } from "@talos/client";
import { createContext, lazy, type ReactNode, Suspense, useContext, useEffect, useState } from "react";

const LazyMissionFilesPanel = lazy(() => import("./MissionFiles").then((m) => ({ default: m.MissionFilesPanel })));

/** Re-renders every `ms` while `active` (live durations). */
export function useNow(active: boolean, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  return now;
}

interface PanelApi {
  openFiles: (missionId: string, tab?: MissionFileName, options?: { diff?: boolean }) => void;
}
const PanelContext = createContext<PanelApi | null>(null);

/** Wraps a conversation: "Arquivos", "Ver plano", "Ver no arquivo" open the same panel. */
export function MissionPanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ missionId: string; tab: MissionFileName; diff: boolean } | null>(null);
  const api: PanelApi = {
    openFiles: (missionId, tab = "mission.md", options = {}) =>
      setOpen({ missionId, tab, diff: Boolean(options.diff) }),
  };
  return (
    <PanelContext.Provider value={api}>
      {children}
      {open && (
        <Suspense fallback={null}>
          <LazyMissionFilesPanel
            missionId={open.missionId}
            tab={open.tab}
            diff={open.diff}
            onTab={(tab) => setOpen((o) => (o ? { ...o, tab, diff: false } : o))}
            onClose={() => setOpen(null)}
          />
        </Suspense>
      )}
    </PanelContext.Provider>
  );
}

export const useMissionPanel = () => useContext(PanelContext);
