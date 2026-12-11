import { LocalAppView } from "@/components/local-apps/LocalAppView";
import { useOrg } from "@/components/org-context";

/** Single Mini-App page inside the workspace shell (`/org/$orgId/apps/$appId`). */
export function LocalAppPage({ appId }: { appId: string }) {
  const { org } = useOrg();
  return <LocalAppView key={appId} orgId={org.id} appId={appId} />;
}
