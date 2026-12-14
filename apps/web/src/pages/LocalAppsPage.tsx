import { useAuthConfig } from "@talos/client";
import { EmptyState, PageHeader } from "@talos/ui";
import { LoadingCards } from "@/components/Loading";
import { LocalAppsSection } from "@/components/local-apps/LocalAppsSection";
import { useLocalAppsWords } from "@/components/local-apps/words";
import { useOrg } from "@/components/org-context";

/**
 * Workspace Mini-Apps catalog page (`/org/$orgId/apps`).
 * Adapted from OpenMausBot (`src/components/published-apps/PublishedAppsPage.tsx`, Apache-2.0).
 */
export function LocalAppsPage() {
  const { org } = useOrg();
  const auth = useAuthConfig();
  const w = useLocalAppsWords();
  return (
    <div className="page page--list">
      <PageHeader title={w.title} meta={w.subtitle} />
      {auth.isLoading ? (
        <LoadingCards count={2} />
      ) : auth.data?.localApps === true ? (
        <LocalAppsSection orgId={org.id} />
      ) : (
        <EmptyState size="page" icon="layers" title={w.frame.disabledTitle}>
          {w.frame.disabledText}
        </EmptyState>
      )}
    </div>
  );
}
