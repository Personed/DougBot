import { type KanbanList, type KanbanStageKind, useUpdateKanbanList } from "@talos/client";
import { Button, Dialog, DialogBody, DialogFooter, Field, Input, Select } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useKanbanFailed } from "./parts";

/** Configure funnel stage kind (`open`/`won`/`lost`), WIP limit, and stale threshold for a board list. */
export function KanbanListSettingsDialog({
  boardId,
  list,
  onClose,
}: {
  boardId: string;
  list: KanbanList | null;
  onClose: () => void;
}) {
  if (!list) return null;
  return <ListSettingsInner key={list.id} boardId={boardId} list={list} onClose={onClose} />;
}

function ListSettingsInner({ boardId, list, onClose }: { boardId: string; list: KanbanList; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const update = useUpdateKanbanList(org.id, boardId);
  const [stageKind, setStageKind] = useState<string>(list.stageKind ?? "");
  const [wip, setWip] = useState(list.wipLimit ? String(list.wipLimit) : "");
  const [staleHours, setStaleHours] = useState(list.staleAfterHours ? String(list.staleAfterHours) : "");

  const parseOptionalInt = (raw: string): number | null => {
    const t = raw.trim();
    if (!t) return null;
    const n = Number.parseInt(t, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const save = () => {
    update.mutate(
      {
        listId: list.id,
        stageKind: (stageKind || null) as KanbanStageKind | null,
        wipLimit: parseOptionalInt(wip),
        staleAfterHours: parseOptionalInt(staleHours),
      },
      { onError: failed, onSuccess: onClose },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !update.isPending && onClose()}
      title={`${t("kanban.list.settings")}: ${list.name}`}
      closeLabel={t("common.close")}
      width={460}
    >
      <DialogBody className="kb-new">
        <Field label={t("kanban.list.stageKind")}>
          <Select
            aria-label={t("kanban.list.stageKind")}
            value={stageKind}
            onValueChange={setStageKind}
            options={[
              { value: "", label: t("kanban.list.stageNone") },
              { value: "open", label: t("kanban.list.stageOpen") },
              { value: "won", label: t("kanban.list.stageWon") },
              { value: "lost", label: t("kanban.list.stageLost") },
            ]}
          />
        </Field>
        <Field label={t("kanban.list.wipLimit")}>
          <Input
            type="number"
            min={1}
            max={1000}
            value={wip}
            placeholder="—"
            onChange={(e) => setWip(e.target.value)}
          />
        </Field>
        <Field label={t("kanban.list.staleAfterHours")}>
          <Input
            type="number"
            min={1}
            max={8760}
            value={staleHours}
            placeholder="—"
            onChange={(e) => setStaleHours(e.target.value)}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={update.isPending}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={update.isPending} onClick={save}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
