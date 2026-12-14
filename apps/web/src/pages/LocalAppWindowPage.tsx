import { type Me, useMe } from "@talos/client/boot";
import { membershipIn } from "@talos/client/lib/guards";
import { DesktopDragStrip } from "@/components/DesktopWindow";
import { LocalAppView } from "@/components/local-apps/LocalAppView";
import { NotMember } from "@/components/NotMember";
import { OrgProvider } from "@/components/org-context";
import { SuspendedScreen } from "@/components/Standing";
import { inDesktopApp } from "@/lib/desktop-env";
import { RealtimeProvider } from "@/realtime/context";

/**
 * Standalone Mini-App window page (`/local-app/$orgId/$appId`, outside the workspace/chat chrome).
 * Adapted from OpenMausBot (`src/local-app-window.tsx`, Apache-2.0).
 */
export function LocalAppWindowPage({ orgId, appId }: { orgId: string; appId: string }) {
  return <LocalAppView key={`${orgId}:${appId}`} orgId={orgId} appId={appId} standalone />;
}

/** Route wrapper kept in the lazy page chunk so `RealtimeProvider`/`Standing` stay out of the initial entry bundle. */
export function StandaloneLocalAppShell({ orgId, appId, loadedMe }: { orgId: string; appId: string; loadedMe: Me }) {
  const me = useMe().data ?? loadedMe;
  const membership = membershipIn(me, orgId);
  const strip = inDesktopApp() && <DesktopDragStrip />;

  if (!membership) return <NotMember me={me} orgId={orgId} removedFrom={null} strip={strip} />;

  if (membership.standing?.state === "suspended") {
    return (
      <OrgProvider org={membership} me={me}>
        <RealtimeProvider orgId={membership.id}>
          {strip}
          <SuspendedScreen org={membership} me={me} />
        </RealtimeProvider>
      </OrgProvider>
    );
  }

  return (
    <OrgProvider org={membership} me={me}>
      <RealtimeProvider orgId={membership.id}>
        <LocalAppWindowPage orgId={membership.id} appId={appId} />
      </RealtimeProvider>
    </OrgProvider>
  );
}
