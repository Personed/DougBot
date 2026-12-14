import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { useAfterBoot } from "@/lib/after-boot";
import {
  type CarriedSearch,
  type HeaderSearch,
  HeaderSearchContext,
  isHeaderSearchRequested,
  subscribeHeaderSearchDemand,
} from "./header-search-context";

const LazyHeaderSearchBridge = lazy(() =>
  import("./useWorkspaceSearch").then((m) => ({ default: m.HeaderSearchBridge })),
);

/**
 * Non-remounting HeaderSearch provider: keeps `HeaderSearchContext` at `null` during initial boot/home render
 * without pulling `useWorkspaceSearch`/`useDirectory`/`engine` into `org.$orgId`, then mounts on demand or once the
 * first screen is up (`useAfterBoot`).
 */
export function DeferredHeaderSearchProvider({ children }: { children: ReactNode }) {
  const booted = useAfterBoot();
  const [requested, setRequested] = useState(isHeaderSearchRequested);
  const ready = booted || requested;
  const [value, setValue] = useState<HeaderSearch | null>(null);
  const fieldRef = useRef<{ focus: () => void } | null>(null);
  const carryRef = useRef<CarriedSearch | null>(null);

  useEffect(() => {
    if (ready) return;
    if (isHeaderSearchRequested()) setRequested(true);
    return subscribeHeaderSearchDemand(() => setRequested(true));
  }, [ready]);

  return (
    <HeaderSearchContext.Provider value={value}>
      {children}
      {ready && (
        <Suspense fallback={null}>
          <LazyHeaderSearchBridge fieldRef={fieldRef} carryRef={carryRef} onSync={setValue} />
        </Suspense>
      )}
    </HeaderSearchContext.Provider>
  );
}
