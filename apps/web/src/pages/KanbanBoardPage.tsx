import {
  ApiError,
  checklistCount,
  dueState,
  formatFieldValue,
  isCardStale,
  type KanbanBoard,
  type KanbanCard,
  type KanbanList,
  useApi,
  useCreateKanbanCard,
  useCreateKanbanList,
  useDeleteKanbanBoard,
  useDeleteKanbanCard,
  useDeleteKanbanList,
  useKanbanBoard,
  useUpdateKanbanBoard,
  useUpdateKanbanCard,
  useUpdateKanbanList,
} from "@talos/client";
import {
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  DougCheer,
  EmptyState,
  FilterToggle,
  Icon,
  Input,
  type LineFact,
  Menu,
  MenuItem,
  MenuSeparator,
  PageHeader,
  SearchField,
  Segmented,
  Select,
} from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { KanbanAccessDialog } from "@/components/kanban/KanbanAccessDialog";
import { KanbanCalendar } from "@/components/kanban/KanbanCalendar";
import { KanbanCardDialog } from "@/components/kanban/KanbanCardDialog";
import { KanbanCsvDialog } from "@/components/kanban/KanbanCsvDialog";
import { KanbanFieldsDialog } from "@/components/kanban/KanbanFieldsDialog";
import { KanbanLabelsDialog } from "@/components/kanban/KanbanLabelsDialog";
import { KanbanListSettingsDialog } from "@/components/kanban/KanbanListSettingsDialog";
import { KanbanTable } from "@/components/kanban/KanbanTable";
import {
  DeleteCardDialog,
  downloadCsv,
  dueWords,
  KanbanFaces,
  KanbanLabelChip,
  useCopyKanbanLink,
  useKanbanFailed,
  useKanbanPeople,
} from "@/components/kanban/parts";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import {
  BoardColumn,
  BoardFrame,
  type CardDrag,
  CardFace,
  CardSlots,
  orderAfterDrop,
  useListDrag,
} from "@/components/portal/board-parts";
import { contextMenuHandler, type MenuEntry } from "@/lib/context-menu";
import { useOpenParam } from "@/lib/open-param";
import { type CardMove, type DropResult, useIssueDrag } from "./issue-drag";
import "./issues.css";
import "./portal.css";
import "./kanban.css";

interface BoardFilters {
  q: string;
  listId: string;
  label: string;
  memberId: string;
  staleOnly: boolean;
  showArchived: boolean;
  sortBy: string;
  sortDir: "asc" | "desc";
}

const DEFAULT_FILTERS: BoardFilters = {
  q: "",
  listId: "",
  label: "",
  memberId: "",
  staleOnly: false,
  showArchived: false,
  sortBy: "position",
  sortDir: "asc",
};

/**
 * One board or CRM pipeline (docs/adr/doug-0050-boards.md, doug-0088): supports Board, Table (`?view=table`),
 * and Calendar (`?view=calendar`), plus search/filter/sort, custom fields, funnel aggregations, CSV import/export,
 * and per-board privacy ACL.
 */
export function KanbanBoardPage({ boardId }: { boardId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [cardId, setCardId] = useOpenParam("card");
  const [view, setView] = useOpenParam("view");
  const [filters, setFilters] = useState<BoardFilters>(DEFAULT_FILTERS);
  const query = useKanbanBoard(org.id, boardId, filters.showArchived ? { includeArchived: true } : undefined);
  const board = query.data;

  const filteredCards = useMemo(() => {
    if (!board) return [];
    const listById = new Map(board.lists.map((l) => [l.id, l]));
    const needle = filters.q.trim().toLowerCase();
    let list = board.lists.flatMap((l) => l.cards);
    if (needle) {
      list = list.filter(
        (c) =>
          c.title.toLowerCase().includes(needle) ||
          c.description.toLowerCase().includes(needle) ||
          c.contact?.name.toLowerCase().includes(needle) ||
          c.company?.name.toLowerCase().includes(needle),
      );
    }
    if (filters.listId) list = list.filter((c) => c.listId === filters.listId);
    if (filters.label) list = list.filter((c) => c.labels.includes(filters.label));
    if (filters.memberId) list = list.filter((c) => c.members.some((m) => m.id === filters.memberId));
    if (filters.staleOnly) {
      list = list.filter((c) => {
        const l = listById.get(c.listId);
        return l ? isCardStale(c, l) : false;
      });
    }

    const dir = filters.sortDir === "desc" ? -1 : 1;
    const sb = filters.sortBy;
    return [...list].sort((a, b) => {
      if (sb.startsWith("field:")) {
        const fid = sb.slice(6);
        const va = a.values?.[fid];
        const vb = b.values?.[fid];
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
        return String(va).localeCompare(String(vb)) * dir;
      }
      if (sb === "title") return a.title.localeCompare(b.title) * dir;
      if (sb === "due") {
        if (!a.due && !b.due) return 0;
        if (!a.due) return 1;
        if (!b.due) return -1;
        return a.due.localeCompare(b.due) * dir;
      }
      if (sb === "updatedAt") return (Date.parse(a.updatedAt) - Date.parse(b.updatedAt)) * dir;
      const la = listById.get(a.listId)?.position ?? 0;
      const lb = listById.get(b.listId)?.position ?? 0;
      if (la !== lb) return (la - lb) * dir;
      return (a.position - b.position) * dir;
    });
  }, [board, filters]);

  if (query.isLoading)
    return (
      <div className="page page--list kanban">
        <LoadingCards count={3} />
      </div>
    );
  if (!board)
    return (
      <div className="page page--list kanban">
        <BackCrumb />
        {query.error instanceof ApiError && (query.error.status === 404 || query.error.status === 403) ? (
          <EmptyState size="page" icon="table" title={t("kanban.board.notFound")} />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </div>
    );

  const activeView = view === "table" ? "table" : view === "calendar" ? "calendar" : "board";
  const hasFilters =
    filters.q !== "" ||
    filters.listId !== "" ||
    filters.label !== "" ||
    filters.memberId !== "" ||
    filters.staleOnly ||
    filters.showArchived ||
    filters.sortBy !== "position";

  const filteredBoard: KanbanBoard = hasFilters
    ? {
        ...board,
        lists: board.lists.map((l) => ({
          ...l,
          cards: filteredCards.filter((c) => c.listId === l.id),
        })),
      }
    : board;

  return (
    <div className="page page--list kanban kb-page">
      <Head board={board} view={activeView} onView={(v) => setView(v === "board" ? null : v)} />
      <FilterToolbar board={board} filters={filters} hasFilters={hasFilters} onChange={setFilters} />
      {activeView === "calendar" ? (
        <KanbanCalendar board={filteredBoard} onOpen={setCardId} />
      ) : activeView === "table" ? (
        <KanbanTable
          board={board}
          cards={filteredCards}
          onOpen={setCardId}
          sortBy={filters.sortBy}
          sortDir={filters.sortDir}
          onSort={(col) =>
            setFilters((prev) => ({
              ...prev,
              sortBy: col,
              sortDir: prev.sortBy === col && prev.sortDir === "asc" ? "desc" : "asc",
            }))
          }
        />
      ) : (
        <Board board={filteredBoard} fullBoard={board} disableDrag={hasFilters} onOpen={setCardId} />
      )}
      <KanbanCardDialog board={board} cardId={cardId} onClose={() => setCardId(null)} />
    </div>
  );
}

function BackCrumb() {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <Link to="/org/$orgId/kanban" params={{ orgId: org.id }} className="kb-crumb">
      <Icon name="chevronLeft" size={16} />
      {t("kanban.board.all")}
    </Link>
  );
}

function FilterToolbar({
  board,
  filters,
  hasFilters,
  onChange,
}: {
  board: KanbanBoard;
  filters: BoardFilters;
  hasFilters: boolean;
  onChange: (next: BoardFilters | ((prev: BoardFilters) => BoardFilters)) => void;
}) {
  const { t } = useTranslation();
  const people = useKanbanPeople();
  const memberChoices = people.choices();
  const customFields = board.fields ?? [];

  return (
    <div className="kb-toolbar">
      <SearchField
        size="sm"
        value={filters.q}
        placeholder={t("kanban.board.searchPlaceholder")}
        aria-label={t("kanban.board.searchPlaceholder")}
        clearLabel={t("common.close")}
        onClear={() => onChange((prev) => ({ ...prev, q: "" }))}
        onChange={(e) => onChange((prev) => ({ ...prev, q: e.target.value }))}
      />
      {board.lists.length > 0 && (
        <Select
          size="sm"
          aria-label={t("kanban.detail.list")}
          value={filters.listId}
          onValueChange={(listId) => onChange((prev) => ({ ...prev, listId }))}
          options={[
            { value: "", label: t("kanban.board.filterAllLists") },
            ...board.lists.map((l) => ({ value: l.id, label: l.name })),
          ]}
        />
      )}
      {board.labels.length > 0 && (
        <Select
          size="sm"
          aria-label={t("kanban.detail.labels")}
          value={filters.label}
          onValueChange={(label) => onChange((prev) => ({ ...prev, label }))}
          options={[
            { value: "", label: t("kanban.board.filterAllLabels") },
            ...board.labels.map((l) => ({ value: l.id, label: l.name })),
          ]}
        />
      )}
      {memberChoices.length > 0 && (
        <Select
          size="sm"
          aria-label={t("kanban.detail.members")}
          value={filters.memberId}
          onValueChange={(memberId) => onChange((prev) => ({ ...prev, memberId }))}
          options={[
            { value: "", label: t("kanban.board.filterAllMembers") },
            ...memberChoices.map((m) => ({ value: m.id, label: m.name })),
          ]}
        />
      )}
      <FilterToggle
        pressed={filters.staleOnly}
        onPressedChange={(staleOnly) => onChange((prev) => ({ ...prev, staleOnly }))}
      >
        {t("kanban.board.filterStaleOnly")}
      </FilterToggle>
      <FilterToggle
        pressed={filters.showArchived}
        onPressedChange={(showArchived) => onChange((prev) => ({ ...prev, showArchived }))}
      >
        {t("kanban.board.showArchived")}
      </FilterToggle>
      <Select
        size="sm"
        aria-label={t("kanban.board.sortByPosition")}
        value={filters.sortBy}
        onValueChange={(sortBy) => onChange((prev) => ({ ...prev, sortBy }))}
        options={[
          { value: "position", label: t("kanban.board.sortByPosition") },
          { value: "updatedAt", label: t("kanban.board.sortByUpdated") },
          { value: "due", label: t("kanban.board.sortByDue") },
          { value: "title", label: t("kanban.board.sortByTitle") },
          ...customFields.map((f) => ({
            value: `field:${f.id}`,
            label: t("kanban.board.sortByField", { name: f.name }),
          })),
        ]}
      />
      {hasFilters && (
        <Button size="sm" variant="ghost" onClick={() => onChange(DEFAULT_FILTERS)}>
          {t("kanban.board.clearFilters")}
        </Button>
      )}
    </div>
  );
}

/** The board's head: the way back, its name (renamed in place), view switcher, and board options menu. */
function Head({
  board,
  view,
  onView,
}: {
  board: KanbanBoard;
  view: "board" | "table" | "calendar";
  onView: (view: "board" | "table" | "calendar") => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const navigate = useNavigate();
  const failed = useKanbanFailed();
  const update = useUpdateKanbanBoard(org.id, board.id);
  const remove = useDeleteKanbanBoard(org.id);
  const [renaming, setRenaming] = useState(false);
  const [labels, setLabels] = useState(false);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cards = board.lists.reduce((n, l) => n + l.cards.length, 0);
  const done = board.lists.reduce((n, l) => n + l.cards.filter((c) => c.done).length, 0);

  const exportBoard = async () => {
    try {
      const csv = await api.kanban.exportCsv(org.id, board.id);
      const slug =
        board.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "board";
      downloadCsv(`${slug}.csv`, csv);
    } catch (err) {
      failed(err);
    }
  };

  const aggFields = (board.aggregations?.fields ?? [])
    .filter((f) => f.count > 0)
    .map((f) => {
      const def = board.fields?.find((d) => d.id === f.fieldId);
      const val = def ? formatFieldValue(def, f.sum, i18n.language) : String(f.sum);
      return `${f.fieldName}: ${val}`;
    });

  return (
    <div className="kb-head">
      <BackCrumb />
      <PageHeader
        title={
          renaming ? (
            <NameField
              label={t("kanban.board.name")}
              start={board.name}
              className="kb-head__rename"
              onDone={(name) => {
                setRenaming(false);
                if (name && name !== board.name) update.mutate({ name }, { onError: failed });
              }}
            />
          ) : (
            <button
              type="button"
              className="kb-head__name"
              title={t("kanban.board.rename")}
              onClick={() => setRenaming(true)}
            >
              {board.name}
            </button>
          )
        }
        meta={[
          board.description,
          [
            t("kanban.meta.cards", { count: cards }),
            ...(done > 0 ? [t("kanban.meta.done", { count: done })] : []),
            ...aggFields,
          ].join(" · "),
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            <Segmented
              size="sm"
              label={t("kanban.board.views")}
              value={view}
              onValueChange={onView}
              options={[
                { value: "board", label: t("kanban.board.viewBoard") },
                { value: "table", label: t("kanban.board.viewTable") },
                { value: "calendar", label: t("kanban.board.viewCalendar") },
              ]}
            />
            <Menu
              align="end"
              label={t("kanban.board.actions")}
              trigger={<Button size="sm" iconOnly icon="more" aria-label={t("kanban.board.actions")} />}
            >
              <MenuItem icon="edit" onSelect={() => setRenaming(true)}>
                {t("kanban.board.rename")}
              </MenuItem>
              <MenuItem icon="flag" onSelect={() => setLabels(true)}>
                {t("kanban.board.labels")}
              </MenuItem>
              <MenuItem icon="table" onSelect={() => setFieldsOpen(true)}>
                {t("kanban.board.fields")}
              </MenuItem>
              {board.canManageAccess !== false && (
                <MenuItem icon="lock" onSelect={() => setAccessOpen(true)}>
                  {t("kanban.board.privacy")}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem icon="download" onSelect={() => void exportBoard()}>
                {t("kanban.board.exportCsv")}
              </MenuItem>
              <MenuItem icon="upload" onSelect={() => setCsvOpen(true)}>
                {t("kanban.board.importCsv")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon="trash" danger onSelect={() => setDeleting(true)}>
                {t("kanban.board.delete")}
              </MenuItem>
            </Menu>
          </>
        }
      />
      <KanbanLabelsDialog open={labels} board={board} onClose={() => setLabels(false)} />
      <KanbanFieldsDialog open={fieldsOpen} board={board} onClose={() => setFieldsOpen(false)} />
      <KanbanAccessDialog open={accessOpen} board={board} onClose={() => setAccessOpen(false)} />
      <KanbanCsvDialog open={csvOpen} mode="board" board={board} onClose={() => setCsvOpen(false)} />
      <Dialog
        open={deleting}
        onOpenChange={(o) => !o && setDeleting(false)}
        title={t("kanban.board.deleteTitle")}
        description={t("kanban.board.deleteText", { name: board.name })}
        closeLabel={t("common.close")}
        width={440}
      >
        <DialogFooter>
          <Button disabled={remove.isPending} onClick={() => setDeleting(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(board.id, {
                onError: failed,
                onSuccess: () => void navigate({ to: "/org/$orgId/kanban", params: { orgId: org.id } }),
              })
            }
          >
            {t("kanban.board.delete")}
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}

const byPosition = <T extends { position: number }>(items: readonly T[]) =>
  [...items].sort((a, b) => a.position - b.position);

/** The lists and their cards, with drags, funnel totals, stale/WIP indicators, and "Adicionar lista" at the end. */
function Board({
  board,
  fullBoard,
  disableDrag,
  onOpen,
}: {
  board: KanbanBoard;
  fullBoard: KanbanBoard;
  disableDrag: boolean;
  onOpen: (cardId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const helpId = useId();
  const updateCard = useUpdateKanbanCard(org.id, board.id);
  const updateList = useUpdateKanbanList(org.id, board.id);
  const createList = useCreateKanbanList(org.id, board.id);
  const removeList = useDeleteKanbanList(org.id, board.id);
  const removeCard = useDeleteKanbanCard(org.id, board.id);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [listSettings, setListSettings] = useState<KanbanList | null>(null);
  const [deletingList, setDeletingList] = useState<KanbanList | null>(null);
  const [moveCardsTo, setMoveCardsTo] = useState<string>("");
  const [movingCards, setMovingCards] = useState(false);
  const [deletingCard, setDeletingCard] = useState<KanbanCard | null>(null);
  const lists = byPosition(board.lists).map((l) => ({ ...l, cards: byPosition(l.cards) }));
  const fullLists = byPosition(fullBoard.lists).map((l) => ({ ...l, cards: byPosition(l.cards) }));
  const deletingFullList = deletingList ? (fullLists.find((l) => l.id === deletingList.id) ?? deletingList) : null;
  const otherLists = deletingFullList ? fullLists.filter((l) => l.id !== deletingFullList.id) : [];
  const deletingListBusy = movingCards || removeList.isPending;
  const nameOf = (id: string) => lists.find((l) => l.id === id)?.name ?? "";
  const primaryNumeric = (fullBoard.fields ?? []).find((f) => f.type === "currency" || f.type === "number");

  const moveCard = (card: KanbanCard, listId: string, position: number) =>
    updateCard.mutate({ cardId: card.id, listId, position }, { onError: failed });
  const onDrop = ({ id, from, to, index, fromIndex }: CardMove): DropResult => {
    const card = lists.flatMap((l) => l.cards).find((c) => c.id === id);
    if (!card || (from === to && index === fromIndex)) return { changed: false };
    moveCard(card, to, index);
    return { changed: true };
  };
  const dnd = useIssueDrag<KanbanCard>({
    groups: lists.map((l) => ({ id: l.id, items: l.cards })),
    layout: "board",
    onDrop,
    words: {
      picked: (c) => t("kanban.drag.picked", { title: c.title }),
      moved: (c, group, position, total) =>
        t("kanban.drag.moved", { title: c.title, group: nameOf(group), position, total }),
      dropped: (c, group) => t("kanban.drag.dropped", { title: c.title, group: nameOf(group) }),
      canceled: (c) => t("kanban.drag.canceled", { title: c.title }),
    },
  });

  const ids = lists.map((l) => l.id);
  const moveList = (id: string, position: number) => updateList.mutate({ listId: id, position }, { onError: failed });
  const listDrag = useListDrag({
    ids,
    enabled: !disableDrag,
    onOrder: (next) => {
      const moved = ids.find((id) => orderAfterDrop(ids, id, next.indexOf(id)).join() === next.join());
      if (moved) moveList(moved, next.indexOf(moved));
    },
  });

  return (
    <div ref={dnd.root} className="kb-boardview">
      <p id={helpId} className="ac-visually-hidden">
        {t("kanban.drag.help")}
      </p>
      <p className="ac-visually-hidden" aria-live="assertive">
        {dnd.live}
      </p>
      <BoardFrame className="plan-board">
        {lists.map((list, i) => {
          const listAgg = fullBoard.aggregations?.byList[list.id];
          const sumMetric = primaryNumeric ? listAgg?.fields[primaryNumeric.id] : undefined;
          const hasSum = primaryNumeric && sumMetric && sumMetric.count > 0;
          const staleCount = listAgg?.staleCount ?? 0;
          const wipExceeded = listAgg?.wipExceeded ?? false;
          const showStats = hasSum || staleCount > 0 || wipExceeded;
          return (
            <BoardColumn
              key={list.id}
              className="plan-col"
              name={list.name}
              count={dnd.count(list.id)}
              countKey={list.id}
              over={dnd.over === list.id}
              data-list={list.id}
              data-lifted={listDrag.lifted === list.id || undefined}
              data-list-drop={listDrag.drop?.id === list.id ? listDrag.drop.where : undefined}
              headProps={
                renaming === list.id || disableDrag ? undefined : { ...listDrag.head(list.id), "data-grab": "" }
              }
              title={
                renaming === list.id ? (
                  <NameField
                    label={t("kanban.list.name")}
                    start={list.name}
                    className="issues-col__rename"
                    onDone={(name) => {
                      setRenaming(null);
                      if (name && name !== list.name) updateList.mutate({ listId: list.id, name }, { onError: failed });
                    }}
                  />
                ) : (
                  <h2>
                    <button
                      type="button"
                      className="plan-col__name"
                      title={t("kanban.list.rename")}
                      onClick={() => setRenaming(list.id)}
                    >
                      {list.name}
                    </button>
                  </h2>
                )
              }
              headEnd={
                renaming !== list.id && (
                  <Menu
                    align="end"
                    trigger={
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        icon="more"
                        aria-label={t("kanban.list.actions", { name: list.name })}
                      />
                    }
                  >
                    <MenuItem icon="edit" onSelect={() => setRenaming(list.id)}>
                      {t("kanban.list.rename")}
                    </MenuItem>
                    <MenuItem icon="settings" onSelect={() => setListSettings(list)}>
                      {t("kanban.list.settings")}
                    </MenuItem>
                    <MenuItem icon="chevronLeft" disabled={i === 0} onSelect={() => moveList(list.id, i - 1)}>
                      {t("kanban.list.moveLeft")}
                    </MenuItem>
                    <MenuItem
                      icon="chevronRight"
                      disabled={i === lists.length - 1}
                      onSelect={() => moveList(list.id, i + 1)}
                    >
                      {t("kanban.list.moveRight")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem icon="trash" danger onSelect={() => setDeletingList(list)}>
                      {t("kanban.list.delete")}
                    </MenuItem>
                  </Menu>
                )
              }
            >
              {showStats && (
                <div className="kb-col__stats">
                  {hasSum && primaryNumeric && (
                    <span className="kb-col__sum tabular">
                      {formatFieldValue(primaryNumeric, sumMetric.sum, i18n.language)}
                    </span>
                  )}
                  {staleCount > 0 && <Chip icon="clock">{t("kanban.list.staleCount", { count: staleCount })}</Chip>}
                  {wipExceeded && list.wipLimit && (
                    <Chip icon="alert">
                      {t("kanban.list.wipExceeded", {
                        count: listAgg?.count ?? list.cards.length,
                        limit: list.wipLimit,
                      })}
                    </Chip>
                  )}
                </div>
              )}
              <CardSlots
                group={list.id}
                dnd={dnd}
                empty={t("kanban.list.empty")}
                render={(card, picked) => (
                  <KanbanCardFace
                    card={card}
                    list={list}
                    board={board}
                    picked={picked}
                    drag={{ ...dnd.card(card, list.id), help: helpId }}
                    onOpen={() => onOpen(card.id)}
                    onDelete={() => setDeletingCard(card)}
                    moves={lists
                      .filter((l) => l.id !== list.id)
                      .map((l) => ({ id: l.id, name: l.name, go: () => moveCard(card, l.id, l.cards.length) }))}
                  />
                )}
              />
              <AddCard boardId={board.id} listId={list.id} />
            </BoardColumn>
          );
        })}
        <section className="plan-add" aria-label={t("kanban.list.add")}>
          <AddList onAdd={(name) => createList.mutate({ name }, { onError: failed })} />
        </section>
      </BoardFrame>
      <KanbanListSettingsDialog boardId={board.id} list={listSettings} onClose={() => setListSettings(null)} />
      <Dialog
        open={deletingFullList !== null}
        onOpenChange={(o) => {
          if (o || deletingListBusy) return;
          setDeletingList(null);
          setMoveCardsTo("");
        }}
        title={t("kanban.list.deleteTitle")}
        description={
          deletingFullList
            ? deletingFullList.cards.length > 0
              ? `${t("kanban.list.deleteText", { name: deletingFullList.name })} (${t("kanban.meta.cards", { count: deletingFullList.cards.length })})`
              : t("kanban.list.deleteText", { name: deletingFullList.name })
            : undefined
        }
        closeLabel={t("common.close")}
        width={440}
      >
        {deletingFullList && deletingFullList.cards.length > 0 && otherLists.length > 0 && (
          <DialogBody>
            <Select
              aria-label={t("kanban.detail.list")}
              value={moveCardsTo}
              onValueChange={setMoveCardsTo}
              options={[
                { value: "", label: t("kanban.list.delete") },
                ...otherLists.map((l) => ({ value: l.id, label: t("kanban.card.moveTo", { list: l.name }) })),
              ]}
            />
          </DialogBody>
        )}
        <DialogFooter>
          <Button
            disabled={deletingListBusy}
            onClick={() => {
              setDeletingList(null);
              setMoveCardsTo("");
            }}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={deletingListBusy}
            onClick={async () => {
              if (!deletingFullList) return;
              const targetList = moveCardsTo ? fullLists.find((l) => l.id === moveCardsTo) : undefined;
              try {
                if (targetList && deletingFullList.cards.length > 0) {
                  setMovingCards(true);
                  let nextPos = targetList.cards.length;
                  for (const card of deletingFullList.cards) {
                    await updateCard.mutateAsync({ cardId: card.id, listId: targetList.id, position: nextPos++ });
                  }
                }
                await removeList.mutateAsync(deletingFullList.id);
                setDeletingList(null);
                setMoveCardsTo("");
              } catch (e) {
                failed(e);
              } finally {
                setMovingCards(false);
              }
            }}
          >
            {t("kanban.list.delete")}
          </Button>
        </DialogFooter>
      </Dialog>
      <DeleteCardDialog
        card={deletingCard}
        onClose={() => setDeletingCard(null)}
        onDelete={(card) => removeCard.mutate(card.id, { onError: failed })}
      />
    </div>
  );
}

/** A name being typed in place (a board's, a list's): Enter or leaving the field keeps it, Esc gives it up. */
function NameField({
  label,
  start,
  className,
  onDone,
}: {
  label: string;
  start: string;
  className?: string;
  onDone: (name: string | null) => void;
}) {
  const [name, setName] = useState(start);
  const gone = useRef(false);
  const done = (value: string | null) => {
    if (gone.current) return;
    gone.current = true;
    onDone(value);
  };
  return (
    <Input
      className={className}
      aria-label={label}
      value={name}
      maxLength={80}
      autoFocus
      onChange={(e) => setName(e.target.value)}
      onBlur={() => done(name.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") done(name.trim() || null);
        if (e.key === "Escape") done(null);
      }}
    />
  );
}

/** "Adicionar lista" at the board's end: a name, Enter adds it; it stays open for the next one. */
function AddList({ onAdd }: { onAdd: (name: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  if (!open) {
    return (
      <Button variant="ghost" icon="plus" block onClick={() => setOpen(true)}>
        {t("kanban.list.add")}
      </Button>
    );
  }
  return (
    <form
      className="plan-add__form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onAdd(name.trim());
        setName("");
      }}
    >
      <Input
        aria-label={t("kanban.list.name")}
        placeholder={t("kanban.list.name")}
        value={name}
        maxLength={80}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      />
      <span className="plan-add__acts">
        <Button type="submit" size="sm" disabled={!name.trim()}>
          {t("kanban.list.add")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="close"
          aria-label={t("common.close")}
          onClick={() => setOpen(false)}
        />
      </span>
    </form>
  );
}

/** "Adicionar cartão" at one list's foot: a title, Enter adds it and keeps the field ready for the next card. */
function AddCard({ boardId, listId }: { boardId: string; listId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const create = useCreateKanbanCard(org.id, boardId);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  if (!open) {
    return (
      <Button variant="ghost" icon="plus" block className="kb-card__add" onClick={() => setOpen(true)}>
        {t("kanban.card.add")}
      </Button>
    );
  }
  return (
    <form
      className="plan-add__form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        create.mutate({ title: title.trim(), listId }, { onError: failed });
        setTitle("");
      }}
    >
      <Input
        aria-label={t("kanban.card.title")}
        placeholder={t("kanban.card.title")}
        value={title}
        maxLength={200}
        autoFocus
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      />
      <span className="plan-add__acts">
        <Button type="submit" size="sm" disabled={!title.trim()}>
          {t("kanban.card.add")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="close"
          aria-label={t("common.close")}
          onClick={() => setOpen(false)}
        />
      </span>
    </form>
  );
}

/** A card on the board: chips (done, stale, archived, labels, due, showOnCard custom fields) and summary facts. */
export function KanbanCardFace({
  card,
  list,
  board,
  picked = false,
  drag,
  moves = [],
  onOpen,
  onDelete,
}: {
  card: KanbanCard;
  list?: KanbanList;
  board: KanbanBoard;
  picked?: boolean;
  drag?: CardDrag;
  moves?: { id: string; name: string; go: () => void }[];
  onOpen: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copyLink = useCopyKanbanLink();
  const labels = card.labels.flatMap((id) => board.labels.find((l) => l.id === id) ?? []);
  const checks = checklistCount(card);
  const due = dueState(card.due, card.done);
  const dueDay = card.due ? dueWords(i18n.language, card.due) : null;
  const stale = list ? isCardStale(card, list) : false;
  const shownFields = (board.fields ?? [])
    .filter((f) => f.showOnCard)
    .flatMap((f) => {
      const formatted = formatFieldValue(f, card.values?.[f.id], i18n.language);
      return formatted ? [{ id: f.id, name: f.name, text: formatted }] : [];
    });

  const rightClick = contextMenuHandler(() => {
    const entries: MenuEntry[] = [
      { kind: "item", id: "link", label: t("kanban.card.copyLink"), icon: "link", run: () => copyLink(card) },
    ];
    if (moves.length > 0) entries.push({ kind: "separator" });
    for (const m of moves)
      entries.push({
        kind: "item",
        id: `move-${m.id}`,
        label: t("kanban.card.moveTo", { list: m.name }),
        icon: "move",
        run: m.go,
      });
    entries.push(
      { kind: "separator" },
      { kind: "item", id: "delete", label: t("kanban.card.delete"), icon: "trash", danger: true, run: onDelete },
    );
    return entries;
  });
  const facts: LineFact[] = [
    ...(card.contact
      ? [{ key: "contact", icon: "person" as const, text: card.contact.name, title: card.contact.name }]
      : []),
    ...(checks
      ? [
          {
            key: "checks",
            icon: "checks" as const,
            text: `${checks.done}/${checks.total}`,
            title: t("kanban.card.checks", checks),
            ...(checks.done === checks.total ? { tone: "ok" as const } : {}),
          },
        ]
      : []),
    ...(card.comments.length > 0
      ? [
          {
            key: "comments",
            icon: "message" as const,
            text: card.comments.length,
            title: t("kanban.card.comments", { count: card.comments.length }),
          },
        ]
      : []),
    ...(card.description.trim()
      ? [{ key: "desc", icon: "document" as const, text: "", title: t("kanban.card.hasDescription") }]
      : []),
  ];
  const chips = card.done || card.archivedAt || stale || labels.length > 0 || dueDay || shownFields.length > 0;
  // Done just now (here or by anyone, live): the Doug rises in its corner and smiles (docs/adr/doug-0060-animations.md).
  const wasDone = useRef(card.done);
  const [cheer, setCheer] = useState(false);
  useEffect(() => {
    if (card.done && !wasDone.current) setCheer(true);
    wasDone.current = card.done;
  }, [card.done]);
  return (
    <CardFace
      id={card.id}
      title={card.title}
      className="kb-card"
      data-done={card.done ? "" : undefined}
      picked={picked}
      drag={drag}
      onOpen={onOpen}
      onContextMenu={rightClick}
      headEnd={
        <Menu
          align="end"
          label={t("kanban.card.actions", { title: card.title })}
          trigger={
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="more"
              aria-label={t("kanban.card.actions", { title: card.title })}
            />
          }
        >
          <MenuItem icon="link" onSelect={() => copyLink(card)}>
            {t("kanban.card.copyLink")}
          </MenuItem>
          {moves.length > 0 && <MenuSeparator />}
          {moves.map((m) => (
            <MenuItem key={m.id} icon="move" onSelect={m.go}>
              {t("kanban.card.moveTo", { list: m.name })}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem icon="trash" danger onSelect={onDelete}>
            {t("kanban.card.delete")}
          </MenuItem>
        </Menu>
      }
      chips={
        chips && (
          <>
            {card.done && (
              <Chip icon="check" tone="done">
                {t("kanban.card.done")}
              </Chip>
            )}
            {stale && <Chip icon="clock">{t("kanban.detail.staleBadge")}</Chip>}
            {card.archivedAt && <Chip icon="archiveBox">{t("kanban.detail.archivedBadge")}</Chip>}
            {dueDay && (
              <Chip
                icon="calendar"
                className="kb-due"
                data-due={due ?? undefined}
                title={t(due === "late" ? "kanban.card.late" : "kanban.card.due", { date: dueDay })}
              >
                {dueDay}
              </Chip>
            )}
            {shownFields.map((sf) => (
              <Chip key={sf.id} title={sf.name}>
                {sf.text}
              </Chip>
            ))}
            {labels.map((label) => (
              <KanbanLabelChip key={label.id} label={label} />
            ))}
          </>
        )
      }
      facts={facts}
      people={<KanbanFaces members={card.members} />}
    >
      {cheer && (
        <span className="kb-card__cheer">
          <DougCheer onDone={() => setCheer(false)} />
        </span>
      )}
    </CardFace>
  );
}
