import { keys, type SaveRunSkillInput, useApi, useRunSkillDraft, useSaveRunSkill } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { can } from "@talos/client/lib/permissions";
import { Alert, Button, Checkbox, Dialog, DialogBody, DialogFooter, Field, Input, Locked, Spinner } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import "./save-run-skill.css";

interface EditableVar {
  id: string;
  origName?: string;
  name: string;
  label: string;
  example: string;
}

/**
 * 1-click "Save as Skill" dialog: compact preview of extracted workflow steps,
 * suggested skill name/trigger description, and optional simple variable fields.
 */
export function SaveRunSkillDialog({
  open,
  runId,
  onClose,
}: {
  open: boolean;
  runId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const baseId = useId();

  const isManager = can(org, "manage_agents");
  const showPersonalToggle = isManager && dir.members.length > 1;

  const draft = useRunSkillDraft(org.id, runId, open && Boolean(runId));
  const save = useSaveRunSkill(org.id);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
  const [vars, setVars] = useState<EditableVar[]>([]);
  const [removedOrig, setRemovedOrig] = useState<Set<string>>(() => new Set());
  const [personal, setPersonal] = useState(!isManager);
  const nextVarId = useRef(1);
  const syncedKey = useRef<string | null>(null);

  const { reset: resetSave } = save;

  useEffect(() => {
    if (!open) {
      syncedKey.current = null;
      resetSave();
      return;
    }
    const d = draft.data;
    if (!d) return;
    const key = `${d.runId}:${d.existingSkill?.id ?? ""}:${d.existingSkill?.version ?? 0}:${d.suggestedName}`;
    if (syncedKey.current === key) return;
    syncedKey.current = key;
    setName(d.suggestedName);
    setDescription(d.suggestedDescription);
    setSkipped(new Set());
    setRemovedOrig(new Set());
    setVars(
      d.inputs.map((v, idx) => ({
        id: `orig-${idx}-${v.name}`,
        origName: v.name,
        name: v.name,
        label: v.label,
        example: v.example,
      })),
    );
    setPersonal(d.existingSkill ? d.existingSkill.ownerUserId !== null : !isManager);
  }, [open, draft.data, isManager, resetSave]);

  const steps = draft.data?.steps ?? [];
  const keptSteps = useMemo(() => steps.filter((s) => !skipped.has(s.id)), [steps, skipped]);
  const dependedByKept = useMemo(() => {
    const out = new Set<string>();
    for (const s of keptSteps) {
      for (const dep of s.dependsOn) out.add(dep);
    }
    return out;
  }, [keptSteps]);

  const toggleStep = (id: string, checked: boolean) => {
    setSkipped((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(id);
      else if (keptSteps.length > 1 && !dependedByKept.has(id)) next.add(id);
      return next;
    });
  };

  const addVariable = () => {
    const idx = nextVarId.current++;
    setVars((prev) => [...prev, { id: `extra-${idx}`, name: "", label: "", example: "" }]);
  };

  const removeVariable = (row: EditableVar) => {
    if (row.origName) {
      const origName = row.origName;
      setRemovedOrig((prev) => new Set(prev).add(origName));
    }
    setVars((prev) => prev.filter((v) => v.id !== row.id));
  };

  const updateVar = (id: string, patch: Partial<Pick<EditableVar, "name" | "example">>) => {
    setVars((prev) => prev.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!runId || !draft.data || save.isPending) return;

    const wasUpdating = Boolean(draft.data.existingSkill);
    const inputEdits: NonNullable<SaveRunSkillInput["inputs"]> = {};
    for (const origName of removedOrig) {
      inputEdits[origName] = { remove: true };
    }
    for (const row of vars) {
      if (row.origName) {
        inputEdits[row.origName] = {
          name: row.name,
          label: row.label,
          example: row.example,
        };
      }
    }
    const extraInputs = vars
      .filter((row) => !row.origName && row.name.trim().length > 0)
      .map((row) => ({
        name: row.name.trim(),
        ...(row.example.trim() ? { example: row.example.trim() } : {}),
      }));

    const payload: SaveRunSkillInput = {
      name: name.trim() || draft.data.suggestedName,
      description: description.trim() || draft.data.suggestedDescription,
      ...(skipped.size > 0 ? { skip: [...skipped] } : {}),
      ...(Object.keys(inputEdits).length > 0 ? { inputs: inputEdits } : {}),
      ...(extraInputs.length > 0 ? { extraInputs } : {}),
      ...(showPersonalToggle || !isManager ? { personal } : {}),
    };

    try {
      const saved = await save.mutateAsync({ runId, input: payload });
      onClose();
      const openSaved = () =>
        void navigate({
          to: "/org/$orgId/settings/$section",
          params: { orgId: org.id, section: "skills" },
          search: { skill: saved.id } as never,
        });
      const actions = wasUpdating
        ? [{ label: t("skills.fromRun.open"), run: openSaved }]
        : [
            { label: t("skills.fromRun.open"), run: openSaved },
            {
              label: t("skills.fromRun.undo"),
              run: () => {
                void api.skills.remove(org.id, saved.id).then(() => {
                  void qc.invalidateQueries({ queryKey: keys.skills(org.id) });
                  toast.show(t("skills.fromRun.undone"));
                });
              },
            },
          ];
      toast.show(t("skills.fromRun.saved", { name: saved.name }), "success", actions);
    } catch {
      // Inline Alert displays `errorText(t, save.error)`.
    }
  };

  const canSave = Boolean(draft.data) && !draft.isLoading && keptSteps.length > 0 && name.trim().length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t("skills.fromRun.title")}
      description={t("skills.fromRun.subtitle")}
      closeLabel={t("common.close")}
      width={480}
    >
      <form onSubmit={handleSubmit}>
        <Locked when={save.isPending}>
          <DialogBody className="save-run-skill__body">
            {draft.isLoading && (
              <div className="save-run-skill__loading">
                <Spinner />
              </div>
            )}

            {draft.isError && (
              <Alert tone="danger">
                {(draft.error as { code?: string })?.code === "skill.run_no_steps"
                  ? t("skills.fromRun.empty")
                  : errorText(t, draft.error)}
              </Alert>
            )}

            {draft.data && (
              <>
                {draft.data.existingSkill && (
                  <Alert tone="neutral" icon="info">
                    {t("skills.fromRun.updating", { name: draft.data.existingSkill.name })}
                  </Alert>
                )}

                <Field label={t("skills.fromRun.name")} id={`${baseId}-name`}>
                  <Input
                    id={`${baseId}-name`}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={64}
                    autoFocus
                  />
                </Field>

                <Field label={t("skills.fromRun.description")} id={`${baseId}-desc`}>
                  <Input
                    id={`${baseId}-desc`}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    maxLength={1024}
                  />
                </Field>

                <div className="save-run-skill__section">
                  <div className="save-run-skill__section-head">
                    <span className="ac-field__label">{t("skills.fromRun.steps", { count: keptSteps.length })}</span>
                  </div>
                  <div className="save-run-skill__steps">
                    {steps.map((step) => {
                      const checked = !skipped.has(step.id);
                      const checkId = `${baseId}-step-${step.id}`;
                      const lockUncheck = checked && (keptSteps.length <= 1 || dependedByKept.has(step.id));
                      return (
                        <div key={step.id} className="save-run-skill__step">
                          {steps.length > 1 && (
                            <Checkbox
                              id={checkId}
                              checked={checked}
                              disabled={lockUncheck}
                              onCheckedChange={(v) => toggleStep(step.id, v)}
                            />
                          )}
                          <label
                            htmlFor={steps.length > 1 ? checkId : undefined}
                            className={`save-run-skill__step-label${checked ? "" : " save-run-skill__step-label--off"}`}
                          >
                            <span className="save-run-skill__step-summary">{step.summary}</span>
                            <span className="save-run-skill__step-kind">{step.appLabel ?? step.kind}</span>
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="save-run-skill__section">
                  <div className="save-run-skill__section-head">
                    <span className="ac-field__label">{t("skills.fromRun.variables")}</span>
                    <Button type="button" variant="ghost" size="sm" icon="plus" onClick={addVariable}>
                      {t("skills.fromRun.addVariable")}
                    </Button>
                  </div>
                  {vars.length > 0 && (
                    <div className="save-run-skill__vars">
                      {vars.map((row) => (
                        <div key={row.id} className="save-run-skill__var-row">
                          <Input
                            value={row.name}
                            onChange={(e) => updateVar(row.id, { name: e.target.value })}
                            placeholder={t("skills.fromRun.varNamePlaceholder")}
                            aria-label={t("skills.fromRun.varNamePlaceholder")}
                            maxLength={40}
                          />
                          <Input
                            value={row.example}
                            onChange={(e) => updateVar(row.id, { example: e.target.value })}
                            placeholder={t("skills.fromRun.varExamplePlaceholder")}
                            aria-label={t("skills.fromRun.varExamplePlaceholder")}
                            maxLength={200}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon="close"
                            aria-label={t("skills.fromRun.removeVariable")}
                            onClick={() => removeVariable(row)}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {showPersonalToggle ? (
                  <div className="save-run-skill__checkrow">
                    <Checkbox id={`${baseId}-personal`} checked={personal} onCheckedChange={setPersonal} />
                    <label htmlFor={`${baseId}-personal`}>{t("skills.fromRun.personalOnly")}</label>
                  </div>
                ) : (
                  !isManager && <p className="small muted">{t("skills.fromRun.personalNote")}</p>
                )}

                {save.isError && <Alert tone="danger">{errorText(t, save.error)}</Alert>}
              </>
            )}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!canSave || save.isPending} loading={save.isPending}>
            {save.isPending ? t("skills.fromRun.saving") : t("skills.fromRun.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
