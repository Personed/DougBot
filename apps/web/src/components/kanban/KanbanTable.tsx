import { formatFieldValue, isCardStale, type KanbanBoard, type KanbanCard, useUpdateKanbanCard } from "@talos/client";
import { Button, Chip, Icon, Select } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { dueWords, KanbanFaces, KanbanLabelChip, useKanbanFailed } from "./parts";

/** Tabular view (`?view=table`) of filtered/sorted board cards with inline stage changes. */
export function KanbanTable({
  board,
  cards,
  onOpen,
  sortBy,
  sortDir,
  onSort,
}: {
  board: KanbanBoard;
  cards: readonly KanbanCard[];
  onOpen: (cardId: string) => void;
  sortBy: string;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const updateCard = useUpdateKanbanCard(org.id, board.id);
  const listById = new Map(board.lists.map((l) => [l.id, l]));
  const listOptions = board.lists.map((l) => ({ value: l.id, label: l.name }));
  const customFields = board.fields ?? [];

  const SortBtn = ({ col, label }: { col: string; label: string }) => {
    const active = sortBy === col;
    return (
      <button type="button" className="kb-table__sort" onClick={() => onSort(col)}>
        <span>{label}</span>
        {active && <Icon name={sortDir === "desc" ? "sortDesc" : "sortAsc"} size={14} />}
      </button>
    );
  };

  if (cards.length === 0) {
    return (
      <div className="kb-table__empty">
        <p className="muted">{t("kanban.board.noResults")}</p>
      </div>
    );
  }

  return (
    <div className="kb-table-wrap">
      <table className="kb-table">
        <thead>
          <tr>
            <th>
              <SortBtn col="title" label={t("kanban.card.title")} />
            </th>
            <th>{t("kanban.detail.list")}</th>
            <th>{t("kanban.detail.members")}</th>
            <th>
              <SortBtn col="due" label={t("kanban.detail.due")} />
            </th>
            <th>{t("kanban.detail.contact")}</th>
            <th>{t("kanban.detail.labels")}</th>
            {customFields.map((f) => (
              <th key={f.id}>
                <SortBtn col={`field:${f.id}`} label={f.name} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cards.map((card) => {
            const list = listById.get(card.listId);
            const stale = list ? isCardStale(card, list) : false;
            return (
              <tr key={card.id} data-archived={card.archivedAt ? "true" : undefined}>
                <td className="kb-table__title-cell">
                  <div className="kb-table__title-row">
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon={card.done ? "stageDone" : "stageTodo"}
                      aria-label={card.done ? t("kanban.card.markOpen") : t("kanban.card.markDone")}
                      onClick={() => updateCard.mutate({ cardId: card.id, done: !card.done }, { onError: failed })}
                    />
                    <button type="button" className="kb-table__open" onClick={() => onOpen(card.id)}>
                      {card.title}
                    </button>
                    {stale && <Chip icon="clock">{t("kanban.detail.staleBadge")}</Chip>}
                    {card.archivedAt && <Chip icon="archiveBox">{t("kanban.detail.archivedBadge")}</Chip>}
                  </div>
                </td>
                <td className="kb-table__stage-cell">
                  <Select
                    aria-label={`${card.title}: ${t("kanban.detail.list")}`}
                    value={card.listId}
                    options={listOptions}
                    onValueChange={(next) =>
                      next !== card.listId && updateCard.mutate({ cardId: card.id, listId: next }, { onError: failed })
                    }
                  />
                </td>
                <td>
                  <KanbanFaces members={card.members} />
                </td>
                <td>{card.due ? dueWords(i18n.language, card.due) : <span className="muted">—</span>}</td>
                <td>
                  {card.contact || card.company ? (
                    <span className="kb-table__crm">
                      {card.contact?.name ?? ""}
                      {card.contact && (card.company?.name || card.contact.companyName) ? " · " : ""}
                      {card.company?.name ?? card.contact?.companyName ?? ""}
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>
                  <div className="kb-table__labels">
                    {card.labels.flatMap((id) => {
                      const label = board.labels.find((l) => l.id === id);
                      return label ? [<KanbanLabelChip key={id} label={label} />] : [];
                    })}
                  </div>
                </td>
                {customFields.map((f) => {
                  const formatted = formatFieldValue(f, card.values?.[f.id], i18n.language);
                  return <td key={f.id}>{formatted || <span className="muted">—</span>}</td>;
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
