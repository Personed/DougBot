import { buildBoardFromTemplate, KANBAN_TEMPLATES, type KanbanTemplate, useCreateKanbanBoard } from "@talos/client";
import { Button, Dialog, DialogBody, DialogFooter, Field, Input } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useKanbanFailed } from "./parts";

/**
 * "Novo quadro" (docs/adr/doug-0050-boards.md): a name and where it starts from, one of the templates (a schedule by
 * week, an action board, a content calendar, a blank one). The lists and labels go in the person's own language, so
 * the server only keeps the words; the new board opens at once.
 */
export function NewBoardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const failed = useKanbanFailed();
  const create = useCreateKanbanBoard(org.id);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<KanbanTemplate["id"]>("actions");
  const say = t as unknown as (key: string) => string;
  const close = () => {
    if (create.isPending) return;
    setName("");
    setTemplate("actions");
    onClose();
  };
  const submit = () => {
    const chosen = KANBAN_TEMPLATES.find((x) => x.id === template) ?? KANBAN_TEMPLATES[0];
    if (!name.trim() || !chosen) return;
    create.mutate(buildBoardFromTemplate(chosen, name.trim(), say), {
      onError: failed,
      onSuccess: (board) => {
        setName("");
        setTemplate("actions");
        onClose();
        void navigate({ to: "/org/$orgId/kanban/$boardId", params: { orgId: org.id, boardId: board.id } });
      },
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={t("kanban.newBoard.title")}
      closeLabel={t("common.close")}
      width={520}
      initialFocus={nameRef}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <DialogBody className="kb-new">
          <Field label={t("kanban.newBoard.name")}>
            <Input
              ref={nameRef}
              value={name}
              maxLength={80}
              placeholder={t("kanban.newBoard.namePlaceholder")}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <fieldset className="kb-new__start">
            <legend className="ac-field__label">{t("kanban.newBoard.start")}</legend>
            <div className="kb-new__options">
              {KANBAN_TEMPLATES.map((x) => (
                <label key={x.id} className="kb-template" data-on={template === x.id || undefined}>
                  <input
                    type="radio"
                    name="kanban-template"
                    value={x.id}
                    checked={template === x.id}
                    onChange={() => setTemplate(x.id)}
                    className="ac-visually-hidden"
                  />
                  <span className="kb-template__name">{say(`kanban.templates.${x.id}.name`)}</span>
                  <span className="kb-template__about">{say(`kanban.templates.${x.id}.about`)}</span>
                  {x.lists.length > 0 && (
                    <span className="kb-template__lists" aria-hidden="true">
                      {x.lists.map((key) => (
                        <span key={key} className="kb-template__list">
                          {say(`kanban.templates.${x.id}.lists.${key}`)}
                        </span>
                      ))}
                    </span>
                  )}
                </label>
              ))}
            </div>
          </fieldset>
        </DialogBody>
        <DialogFooter>
          <Button disabled={create.isPending} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={create.isPending} disabled={!name.trim()}>
            {t("kanban.newBoard.create")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
