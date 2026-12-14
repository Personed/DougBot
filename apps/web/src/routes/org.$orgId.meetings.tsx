import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { MeetingsPage } from "@/pages/MeetingsPage";

type HubTab = "upcoming" | "library" | "insights";
const TABS: readonly HubTab[] = ["upcoming", "library", "insights"];

/** Reuniões (docs/adr/doug-0127-meetings-hub.md); `?tab=library|insights` opens that tab. */
export const Route = createFileRoute("/org/$orgId/meetings")({
  validateSearch: (search: Record<string, unknown>): { tab?: HubTab } => ({
    tab: TABS.includes(search.tab as HubTab) && search.tab !== "upcoming" ? (search.tab as HubTab) : undefined,
  }),
  component: MeetingsRoute,
});

function MeetingsRoute() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Main>
      <MeetingsPage
        tab={tab ?? "upcoming"}
        onTab={(next) => void navigate({ search: { tab: next === "upcoming" ? undefined : next }, replace: true })}
      />
    </Main>
  );
}
