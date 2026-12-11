import type { KanbanAuthor, KanbanCard, KanbanLabel } from "@talos/client";
import { listsAgent } from "@talos/client/lib/audience";
import { errorCode, errorText } from "@talos/client/lib/errors";
import { type AvatarProps, AvatarStack, Button, Chip, Dialog, DialogFooter } from "@talos/ui";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";

/** Shared pieces of the boards' screens (Quadros, docs/adr/doug-0050-boards.md). */

/** The server's `kanban.*` refusals in the person's words (`errors.kanban.*`), anything else as every screen says it. */
const KANBAN_ERRORS: Record<string, string> = {
  "kanban.name": "errors.kanban.name",
  "kanban.due": "errors.kanban.due",
  "kanban.limit": "errors.kanban.limit",
  "kanban.list": "errors.kanban.list",
  "kanban.comment": "errors.kanban.comment",
  "kanban.not_found": "errors.kanban.notFound",
};

export function kanbanErrorText(t: TFunction, error: unknown, locale?: string): string {
  const key = KANBAN_ERRORS[errorCode(error) ?? ""];
  return key ? (t as unknown as (k: string) => string)(key) : errorText(t, error, locale);
}

/** What a refused change says, as a toast: the board's mutations leave their errors to the screen. */
export function useKanbanFailed() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  return (error: unknown) => toast.show(kanbanErrorText(t, error, i18n.language), "error");
}

/** The address that opens one card in its board's dialog, copied to share it. */
export function useCopyKanbanLink() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  return (card: { id: string; boardId: string }) =>
    void copyText(
      `${window.location.origin}/org/${encodeURIComponent(org.id)}/kanban/${encodeURIComponent(card.boardId)}?card=${encodeURIComponent(card.id)}`,
      () => toast.show(t("kanban.card.linkCopied")),
    );
}

/** Browser download helper for UTF-8 CSV exports. */
export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** A label as the board names it: the kit's chip with a mark in its colour (kanban.css). */
export function KanbanLabelChip({ label }: { label: Pick<KanbanLabel, "name" | "color"> }) {
  return (
    <Chip className="kb-label" lead={<span className="kb-swatch kb-swatch--mark" data-kb-color={label.color} />}>
      {label.name}
    </Chip>
  );
}

/** Someone a card names (a member, a comment's writer): a person of the workspace or one of its agents. */
export interface KanbanWho extends KanbanAuthor {
  name: string;
}

/**
 * Who a card's members and comments' writers are, and who can be put on a card: the workspace's people, then the
 * agents the person's lists show (and any agent already on the card, so it can be taken off).
 */
export function useKanbanPeople() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const who = (a: KanbanAuthor): KanbanWho | null => {
    if (a.type === "person") {
      const person = dir.memberById.get(a.id);
      return person ? { ...a, name: person.name } : null;
    }
    const agent = dir.anyAgent(a.id);
    return agent ? { ...a, name: agent.name } : null;
  };
  return {
    who,
    /** A name for anyone, known or not. */
    nameOf: (a: KanbanAuthor) => who(a)?.name ?? t("kanban.detail.someone"),
    known: (list: readonly KanbanAuthor[]) => list.flatMap((a) => who(a) ?? []),
    choices: (on: readonly KanbanAuthor[] = []): KanbanWho[] => [
      ...dir.members.map((m) => ({ type: "person" as const, id: m.userId, name: m.name })),
      ...dir.agents
        .filter((a) => listsAgent(org, a) || on.some((o) => o.type === "agent" && o.id === a.id))
        .map((a) => ({ type: "agent" as const, id: a.id, name: a.name })),
    ],
  };
}

/** A person's photo or initials, an agent's own living symbol. */
export function KanbanFace({ who, ...rest }: { who: KanbanWho } & Pick<AvatarProps, "size" | "title" | "labelled">) {
  return <ActorAvatar actor={{ type: who.type, id: who.id }} name={who.name} {...rest} />;
}

/** The faces of who is on a card, at most `max`. */
export function KanbanFaces({ members, max = 3 }: { members: readonly KanbanAuthor[]; max?: number }) {
  const people = useKanbanPeople().known(members);
  if (people.length === 0) return null;
  return (
    <AvatarStack className="portal-card__who">
      {people.slice(0, max).map((w) => (
        <KanbanFace key={`${w.type}:${w.id}`} who={w} size="xs" title={w.name} labelled />
      ))}
    </AvatarStack>
  );
}

/** A due day (`YYYY-MM-DD`) as a short date in the person's language, read as that day wherever they are. */
export function dueWords(locale: string, due: string, now = new Date()): string {
  const [y, m, d] = due.split("-").map(Number);
  const day = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(day.getFullYear() !== now.getFullYear() && { year: "numeric" }),
  }).format(day);
}

/** Two authors are the same one. */
export const sameWho = (a: KanbanAuthor, b: KanbanAuthor) => a.type === b.type && a.id === b.id;

/** "Excluir este cartão?": asked before a card goes, from its face and from its dialog. */
export function DeleteCardDialog({
  card,
  onClose,
  onDelete,
}: {
  card: KanbanCard | null;
  onClose: () => void;
  onDelete: (card: KanbanCard) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={card !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t("kanban.card.deleteTitle")}
      description={card ? t("kanban.card.deleteText", { title: card.title }) : undefined}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="danger"
          onClick={() => {
            if (card) onDelete(card);
            onClose();
          }}
        >
          {t("kanban.card.delete")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
