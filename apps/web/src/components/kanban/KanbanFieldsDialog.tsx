import {
  type KanbanBoard,
  type KanbanFieldDef,
  type KanbanFieldInput,
  type KanbanFieldType,
  useUpdateKanbanBoard,
} from "@talos/client";
import { Button, Checkbox, Dialog, DialogBody, DialogFooter, EmptyState, Field, Input, Select } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useKanbanFailed } from "./parts";

const FIELD_TYPES: readonly KanbanFieldType[] = [
  "currency",
  "number",
  "text",
  "select",
  "multi_select",
  "date",
  "datetime",
  "email",
  "phone",
  "url",
  "checkbox",
  "person",
  "contact",
];

interface DraftField {
  key: string;
  id?: string;
  name: string;
  type: KanbanFieldType;
  currency: string;
  optionsText: string;
  showOnCard: boolean;
}

const fromDef = (f: KanbanFieldDef, i: number): DraftField => ({
  key: f.id || `f-${i}`,
  id: f.id,
  name: f.name,
  type: f.type,
  currency: f.currency ?? "BRL",
  optionsText: (f.options ?? []).map((o) => o.label).join(", "),
  showOnCard: f.showOnCard === true,
});

/** Manage typed custom fields on a board (`kanban_boards.fields`). */
export function KanbanFieldsDialog({
  open,
  board,
  onClose,
}: {
  open: boolean;
  board: KanbanBoard;
  onClose: () => void;
}) {
  if (!open) return null;
  return <FieldsInner key={board.id} board={board} onClose={onClose} />;
}

function FieldsInner({ board, onClose }: { board: KanbanBoard; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const update = useUpdateKanbanBoard(org.id, board.id);
  const [drafts, setDrafts] = useState<DraftField[]>(() => (board.fields ?? []).map(fromDef));
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<KanbanFieldType>("text");

  const typeOptions = FIELD_TYPES.map((value) => ({
    value,
    label: t(`kanban.fieldsEditor.types.${value}`),
  }));

  const addDraft = () => {
    const clean = newName.trim();
    if (!clean) return;
    setDrafts((list) => [
      ...list,
      {
        key: `new-${Date.now()}-${list.length}`,
        name: clean,
        type: newType,
        currency: "BRL",
        optionsText: "",
        showOnCard: newType === "currency" || newType === "select",
      },
    ]);
    setNewName("");
  };

  const save = () => {
    const fields: KanbanFieldInput[] = drafts
      .filter((d) => d.name.trim())
      .map((d) => {
        const existing = board.fields?.find((f) => f.id === d.id);
        const options =
          d.type === "select" || d.type === "multi_select"
            ? d.optionsText
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
                .map((label) => {
                  const prev = existing?.options?.find((o) => o.label.toLowerCase() === label.toLowerCase());
                  return { ...(prev?.id && { id: prev.id }), label, ...(prev?.color && { color: prev.color }) };
                })
            : undefined;
        return {
          ...(d.id && { id: d.id }),
          name: d.name.trim(),
          type: d.type,
          ...(d.type === "currency" && { currency: d.currency.trim().toUpperCase() || "BRL" }),
          ...(options && { options }),
          showOnCard: d.showOnCard,
        };
      });
    update.mutate({ fields }, { onError: failed, onSuccess: onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !update.isPending && onClose()}
      title={t("kanban.fieldsEditor.title")}
      description={t("kanban.fieldsEditor.subtitle")}
      closeLabel={t("common.close")}
      width={680}
    >
      <DialogBody className="kb-fields">
        {drafts.length === 0 && <EmptyState size="inline">{t("kanban.fieldsEditor.empty")}</EmptyState>}
        <ul className="kb-fields__list">
          {drafts.map((d, idx) => (
            <li key={d.key} className="kb-fields__row">
              <div className="kb-fields__main">
                <Input
                  aria-label={t("kanban.fieldsEditor.name")}
                  value={d.name}
                  maxLength={80}
                  onChange={(e) =>
                    setDrafts((list) => list.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                  }
                />
                <Select
                  aria-label={t("kanban.fieldsEditor.type")}
                  value={d.type}
                  options={typeOptions}
                  onValueChange={(next) =>
                    setDrafts((list) => list.map((x, i) => (i === idx ? { ...x, type: next } : x)))
                  }
                />
                <Button
                  variant="ghost"
                  iconOnly
                  icon="trash"
                  aria-label={t("common.remove")}
                  onClick={() => setDrafts((list) => list.filter((_, i) => i !== idx))}
                />
              </div>
              <div className="kb-fields__extra">
                {d.type === "currency" && (
                  <Field label={t("kanban.fieldsEditor.currency")}>
                    <Input
                      value={d.currency}
                      maxLength={8}
                      onChange={(e) =>
                        setDrafts((list) => list.map((x, i) => (i === idx ? { ...x, currency: e.target.value } : x)))
                      }
                    />
                  </Field>
                )}
                {(d.type === "select" || d.type === "multi_select") && (
                  <Field label={t("kanban.fieldsEditor.optionsPlaceholder")}>
                    <Input
                      value={d.optionsText}
                      placeholder={t("kanban.fieldsEditor.optionsPlaceholder")}
                      onChange={(e) =>
                        setDrafts((list) => list.map((x, i) => (i === idx ? { ...x, optionsText: e.target.value } : x)))
                      }
                    />
                  </Field>
                )}
                <label htmlFor={`kb-show-${d.key}`} className="kb-fields__check">
                  <Checkbox
                    id={`kb-show-${d.key}`}
                    checked={d.showOnCard}
                    onCheckedChange={(on) =>
                      setDrafts((list) => list.map((x, i) => (i === idx ? { ...x, showOnCard: on === true } : x)))
                    }
                  />
                  <span>{t("kanban.fieldsEditor.showOnCard")}</span>
                </label>
              </div>
            </li>
          ))}
        </ul>
        <form
          className="kb-fields__new"
          onSubmit={(e) => {
            e.preventDefault();
            addDraft();
          }}
        >
          <Input
            placeholder={t("kanban.fieldsEditor.name")}
            aria-label={t("kanban.fieldsEditor.name")}
            value={newName}
            maxLength={80}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Select
            aria-label={t("kanban.fieldsEditor.type")}
            value={newType}
            options={typeOptions}
            onValueChange={setNewType}
          />
          <Button type="submit" disabled={!newName.trim()}>
            {t("kanban.fieldsEditor.add")}
          </Button>
        </form>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={update.isPending}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={update.isPending} onClick={save}>
          {t("kanban.fieldsEditor.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
