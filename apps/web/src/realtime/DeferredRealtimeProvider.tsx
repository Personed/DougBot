import type { RealtimeConnection } from "@talos/client";
import { lazy, type ReactNode, Suspense, useEffect, useMemo, useState } from "react";
import { useAfterBoot } from "@/lib/after-boot";
import { createBridgeStore, RealtimeContext } from "./live-context";

const LazyRealtimeRuntimeBridge = lazy(() => import("./context").then((m) => ({ default: m.RealtimeRuntimeBridge })));

const DEMAND_EVENT = "agentes:realtime-needed";
let realtimeRequested = false;

/** Requests immediate mount of the full realtime socket runtime (idempotent). */
export function requestRealtime(): void {
  realtimeRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DEMAND_EVENT));
}

/**
 * Non-remounting realtime provider: renders `{children}` under one stable `RealtimeContext.Provider` immediately
 * and defers importing/connecting the heavy `realtime/context` runtime until on-demand activation or the first quiet
 * moment after the first screen (`useAfterBoot`).
 */
export function DeferredRealtimeProvider({ orgId, children }: { orgId: string; children: ReactNode }) {
  const booted = useAfterBoot();
  const [requested, setRequested] = useState(() => realtimeRequested);
  const ready = booted || requested;
  const [connection, setConnection] = useState<RealtimeConnection | null>(null);
  const bridge = useMemo(() => createBridgeStore(requestRealtime), []);

  useEffect(() => {
    if (ready) return;
    const onDemand = () => setRequested(true);
    if (realtimeRequested) setRequested(true);
    window.addEventListener(DEMAND_EVENT, onDemand);
    return () => window.removeEventListener(DEMAND_EVENT, onDemand);
  }, [ready]);

  const value = useMemo(() => ({ connection, streams: bridge.store }), [connection, bridge]);

  return (
    <RealtimeContext.Provider value={value}>
      {children}
      {ready && (
        <Suspense fallback={null}>
          <LazyRealtimeRuntimeBridge orgId={orgId} onAttach={bridge.attach} onConnection={setConnection} />
        </Suspense>
      )}
    </RealtimeContext.Provider>
  );
}
