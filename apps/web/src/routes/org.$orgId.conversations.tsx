import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { HomeRoster } from "@/components/widgets/HomeRoster";

export const Route = createFileRoute("/org/$orgId/conversations")({
  validateSearch: (search: Record<string, unknown>): { unread?: boolean } =>
    search.unread === true ? { unread: true } : {},
  component: function Conversations() {
    const { unread } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <Main>
        <HomeRoster
          unreadOnly={unread ?? false}
          onFilter={(showUnread) => void navigate({ search: showUnread ? { unread: true } : {}, replace: true })}
        />
      </Main>
    );
  },
});
