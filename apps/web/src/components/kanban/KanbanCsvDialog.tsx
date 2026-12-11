import { type CrmDedupeMode, type KanbanBoard, useImportCrmContactsCsv, useImportKanbanCsv } from "@talos/client";
import { Button, Dialog, DialogBody, DialogFooter, Field, Select, Textarea } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useKanbanFailed } from "./parts";

/** The column names the importer reads, as written in the file: not a translation. */
const CSV_EXAMPLE = "Title,List,Description\n...";

/** Import CSV cards into a board OR contacts into the CRM directory. */
export function KanbanCsvDialog({
  open,
  mode,
  board,
  onClose,
}: {
  open: boolean;
  mode: "board" | "contacts";
  board?: KanbanBoard;
  onClose: () => void;
}) {
  if (!open) return null;
  return <CsvInner key={`${mode}-${board?.id ?? "crm"}`} mode={mode} board={board} onClose={onClose} />;
}

function CsvInner({ mode, board, onClose }: { mode: "board" | "contacts"; board?: KanbanBoard; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const importCards = useImportKanbanCsv(org.id, board?.id ?? "");
  const importContacts = useImportCrmContactsCsv(org.id);

  const [csv, setCsv] = useState("");
  const [listId, setListId] = useState(board?.lists[0]?.id ?? "");
  const [dedupe, setDedupe] = useState<CrmDedupeMode>("merge");
  const [result, setResult] = useState<string | null>(null);

  const pending = importCards.isPending || importContacts.isPending;

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setCsv(await file.text());
    setResult(null);
  };

  const run = () => {
    if (!csv.trim()) return;
    if (mode === "board" && board) {
      importCards.mutate(
        { csv, ...(listId && { listId }) },
        {
          onError: failed,
          onSuccess: (res) => {
            setResult(t("kanban.csv.resultSummary", { created: res.created, errors: res.errors.length }));
          },
        },
      );
      return;
    }
    importContacts.mutate(
      { csv, dedupe },
      {
        onError: failed,
        onSuccess: (res) => {
          setResult(
            t("kanban.csv.contactsResultSummary", {
              created: res.created,
              merged: res.merged,
              skipped: res.skipped,
            }),
          );
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !pending && onClose()}
      title={mode === "board" ? t("kanban.csv.importTitle") : t("kanban.csv.importContactsTitle")}
      description={t("kanban.csv.pasteOrPick")}
      closeLabel={t("common.close")}
      width={560}
    >
      <DialogBody className="kb-new">
        <div className="kb-csv__pick">
          <input
            type="file"
            accept=".csv,text/csv"
            aria-label={t("kanban.csv.pickFile")}
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </div>
        {mode === "board" && board && board.lists.length > 0 && (
          <Field label={t("kanban.csv.targetList")}>
            <Select
              aria-label={t("kanban.csv.targetList")}
              value={listId}
              onValueChange={setListId}
              options={board.lists.map((l) => ({ value: l.id, label: l.name }))}
            />
          </Field>
        )}
        {mode === "contacts" && (
          <Field label={t("kanban.csv.dedupeMode")}>
            <Select
              aria-label={t("kanban.csv.dedupeMode")}
              value={dedupe}
              onValueChange={(v) => setDedupe(v as CrmDedupeMode)}
              options={[
                { value: "merge", label: t("kanban.csv.dedupeMerge") },
                { value: "error", label: t("kanban.csv.dedupeSkip") },
              ]}
            />
          </Field>
        )}
        <Textarea rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={CSV_EXAMPLE} />
        {result && (
          <p className="small" role="status">
            {result}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={pending}>
          {t("common.close")}
        </Button>
        <Button variant="primary" loading={pending} disabled={!csv.trim()} onClick={run}>
          {t("kanban.csv.importAction")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
