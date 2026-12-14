import { createFileRoute } from "@tanstack/react-router";
import { requireUserIn } from "@/app/guards";
import { StandaloneLocalAppShell } from "@/pages/LocalAppWindowPage";

/**
 * Top-level standalone Mini-App window route (`/local-app/$orgId/$appId`):
 * renders outside `/org/$orgId/*` without workspace sidebar or chat chrome.
 */
export const Route = createFileRoute("/local-app/$orgId/$appId")({
  beforeLoad: async ({ context, location, params }) => {
    const me = await requireUserIn(context, location.href, params.orgId);
    return { me };
  },
  component: StandaloneLocalAppRoute,
});

function StandaloneLocalAppRoute() {
  const loaded = Route.useRouteContext();
  const { orgId, appId } = Route.useParams();
  return <StandaloneLocalAppShell orgId={orgId} appId={appId} loadedMe={loaded.me} />;
}
