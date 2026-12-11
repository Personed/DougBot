import { DougLogoImage } from "@talos/ui/boot";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useOrg } from "@/components/org-context";
import { usePersonPresence } from "@/hooks/usePresence";

const LazyDougNap = lazy(() => import("@talos/ui/components/doug-scenes").then((m) => ({ default: m.DougNap })));

/** How long the sidebar's Doug stays awake on screen after the person is back, smiling, before the still logo. */
const SIDEBAR_WAKE_MS = 2000;

/**
 * Deferred presence-aware brand mark: keeps `usePresence` / `streams` and `DougNap` out of initial `org.$orgId` boot chunks.
 */
export function SidebarMarkPresence({ size, className }: { size?: number; className?: string }) {
  const { me } = useOrg();
  const away = usePersonPresence(me.user.id)?.presence === "away";
  const [waking, setWaking] = useState(false);
  const wasAway = useRef(away);
  useEffect(() => {
    if (wasAway.current && !away) {
      setWaking(true);
      const timer = setTimeout(() => setWaking(false), SIDEBAR_WAKE_MS);
      wasAway.current = away;
      return () => clearTimeout(timer);
    }
    wasAway.current = away;
  }, [away]);
  if (!away && !waking) {
    return size ? <DougLogoImage size={size} className={className} label="" /> : <DougLogoImage fill />;
  }
  return (
    <span className={className} style={size ? { width: size, height: size, display: "inline-block" } : undefined}>
      <Suspense fallback={size ? <DougLogoImage size={size} className={className} label="" /> : <DougLogoImage fill />}>
        <LazyDougNap size={size ?? 26} awake={!away} />
      </Suspense>
    </span>
  );
}
