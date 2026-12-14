import { useKanbanBoards } from "@talos/client";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import { Button, EmptyState, GroupedList, GroupedRow, IconButton, SkeletonList } from "@/ui";
import { useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { openKanban, openNewKanban } from "./nav";

/**
 * Quadros on the phone (docs/adr/doug-0050-boards.md), pushed from the home's tools: every board of the workspace, the
 * latest changed first, each with how many cards it holds and how many are done. "+" makes a new one.
 */
export function BoardsScreen() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const boards = useKanbanBoards(orgId);
  const pull = usePullRefresh(() => boards.refetch());
  const list = [...(boards.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <PushedLargeTitle
      title={t("mobile.kanban.title")}
      grouped
      right={<IconButton icon="plus" label={t("mobile.kanban.newBoard")} onPress={openNewKanban} />}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <View style={styles.in}>
        {boards.isLoading ? (
          <SkeletonList rows={4} />
        ) : !boards.data ? (
          <RetryLine onRetry={() => void boards.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState
            size="panel"
            icon="list"
            title={t("mobile.kanban.emptyTitle")}
            subtitle={t("mobile.kanban.emptyText")}
            action={<Button variant="primary" label={t("mobile.kanban.newBoard")} onPress={openNewKanban} />}
          />
        ) : (
          <GroupedList>
            {list.map((b) => (
              <GroupedRow
                key={b.id}
                icon="list"
                label={b.name}
                labelLines={2}
                sub={[
                  b.kind === "crm" ? t("mobile.kanban.crmBadge") : null,
                  b.audience && b.audience.mode !== "everyone" ? t("mobile.kanban.privateBadge") : null,
                  t("mobile.kanban.cards", { count: b.cards }),
                  t("mobile.kanban.doneCount", { count: b.done }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                chevron
                onPress={() => openKanban(b.id)}
              />
            ))}
          </GroupedList>
        )}
      </View>
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  in: { paddingHorizontal: 16, gap: 16 },
});
