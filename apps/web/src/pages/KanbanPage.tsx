import { type KanbanBoardSummary, useKanbanBoards } from "@talos/client";
import { relativeTime } from "@talos/client/lib/format";
import { Button, Chip, EmptyState, Icon, PageHeader, TabPanel, Tabs } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CrmDirectory } from "@/components/kanban/CrmDirectory";
import { NewBoardDialog } from "@/components/kanban/NewBoardDialog";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";
import "./kanban.css";

export type KanbanDirectoryTab = "boards" | "contacts" | "companies";

/**
 * Quadros & CRM (docs/adr/doug-0050-boards.md, doug-0088): workspace boards/pipelines plus Contacts & Companies CRM.
 */
export function KanbanPage({ tab = "boards" }: { tab?: KanbanDirectoryTab }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const boards = useKanbanBoards(org.id, tab === "boards");
  const [creating, setCreating] = useState(false);
  const list = [...(boards.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const empty = tab === "boards" && boards.data !== undefined && list.length === 0;

  return (
    <div className="page page--list kanban">
      <PageHeader
        title={t("kanban.title")}
        meta={t("kanban.subtitle")}
        actions={
          tab === "boards" &&
          !empty && (
            <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
              {t("kanban.new")}
            </Button>
          )
        }
      />
      <Tabs<KanbanDirectoryTab>
        bar="kb-tabs"
        value={tab}
        label={t("kanban.title")}
        onValueChange={(next) =>
          void navigate({
            to: "/org/$orgId/kanban",
            params: { orgId: org.id },
            search: next === "boards" ? {} : { tab: next },
          })
        }
        items={[
          { value: "boards", label: t("kanban.tabs.boards") },
          { value: "contacts", label: t("kanban.tabs.contacts") },
          { value: "companies", label: t("kanban.tabs.companies") },
        ]}
      >
        <TabPanel value="boards">
          {tab === "boards" && (
            <>
              {boards.isLoading && <LoadingCards count={3} />}
              {boards.isError && !boards.data && (
                <ErrorState error={boards.error} onRetry={() => void boards.refetch()} />
              )}
              {empty && (
                <EmptyState
                  size="page"
                  icon="table"
                  title={t("kanban.empty.title")}
                  actions={
                    <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                      {t("kanban.new")}
                    </Button>
                  }
                >
                  {t("kanban.empty.text")}
                </EmptyState>
              )}
              {list.length > 0 && (
                <ul className="kb-boards" aria-label={t("kanban.title")}>
                  {list.map((b) => (
                    <li key={b.id}>
                      <BoardCard board={b} />
                    </li>
                  ))}
                </ul>
              )}
              <NewBoardDialog open={creating} onClose={() => setCreating(false)} />
            </>
          )}
        </TabPanel>
        <TabPanel value="contacts">{tab === "contacts" && <CrmDirectory tab="contacts" />}</TabPanel>
        <TabPanel value="companies">{tab === "companies" && <CrmDirectory tab="companies" />}</TabPanel>
      </Tabs>
    </div>
  );
}

/** A board on the list: its name, kind/privacy chips, description, cards and when it last changed. */
function BoardCard({ board: b }: { board: KanbanBoardSummary }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const now = useNow(60_000);
  const isPrivate = b.audience && b.audience.mode !== "everyone";
  return (
    <Link
      to="/org/$orgId/kanban/$boardId"
      params={{ orgId: org.id, boardId: b.id }}
      className="ac-card ac-card--interactive kb-board"
      aria-label={b.name}
    >
      <span className="kb-board__name">
        <Icon name="table" size={16} />
        <span>{b.name}</span>
        {b.kind === "crm" && <Chip>{t("kanban.meta.crmBadge")}</Chip>}
        {isPrivate && <Chip icon="lock">{t("kanban.meta.privateBadge")}</Chip>}
      </span>
      {b.description && <span className="kb-board__about">{b.description}</span>}
      <span className="kb-board__meta">
        {[
          t("kanban.meta.cards", { count: b.cards }),
          ...(b.done > 0 ? [t("kanban.meta.done", { count: b.done })] : []),
          t("kanban.meta.updated", { when: relativeTime(t, i18n.language, b.updatedAt, new Date(now)) }),
        ].join(" · ")}
      </span>
    </Link>
  );
}
