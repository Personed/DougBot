import { useCommonInstructions, useSetCommonInstructions } from "@talos/client";
import { FIELD_LIMITS } from "@talos/client/lib/field-limits";
import { can } from "@talos/client/lib/permissions";
import {
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Locked,
  overLimit,
  SettingNote,
  Textarea,
} from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useTextLimit } from "@/hooks/useTextLimit";
import { useToast } from "@/lib/toast";

/**
 * Configurações › Geral: standing instructions inherited by all agents unless an agent opts out
 * (docs/adr/doug-0086-common-agent-instructions.md). Auto-saves on blur when changed by anyone with `configure` or `manage_agents`.
 */
export function CommonInstructionsCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const view = useCommonInstructions(org.id).data;
  const set = useSetCommonInstructions(org.id);
  const toast = useToast();
  const limit = useTextLimit(FIELD_LIMITS.commonInstructions);
  const saved = view?.instructions ?? "";
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  if (!view) return null;
  const tooLong = overLimit(text, limit);
  const flush = () => {
    if (!view.canEdit || tooLong) return;
    const cleaned = text.trim();
    if (cleaned === saved) return;
    set.mutate(cleaned, {
      onSuccess: () => toast.show(t("commonInstructions.saved")),
      onError: () => {
        setText(saved);
        toast.show(t("commonInstructions.saveFailed"), "error");
      },
    });
  };
  const title = t("commonInstructions.title");
  return (
    <Card aria-labelledby="sec-common-instructions">
      <CardHeader
        id="sec-common-instructions"
        icon="document"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t("commonInstructions.help") }}
      />
      <Field label={title} id="set-common-instructions">
        <Textarea
          rows={5}
          limit={limit}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={flush}
          readOnly={!view.canEdit}
          placeholder={t("commonInstructions.placeholder")}
        />
      </Field>
      {!view.canEdit && (
        <SettingNote icon="lock" quiet>
          {t("commonInstructions.readOnly")}
        </SettingNote>
      )}
    </Card>
  );
}

/** Modal editor for workspace common instructions, opened from Equipe and any agent's Instruções tab. */
export function CommonInstructionsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const query = useCommonInstructions(org.id, open);
  const set = useSetCommonInstructions(org.id);
  const toast = useToast();
  const limit = useTextLimit(FIELD_LIMITS.commonInstructions);
  const saved = query.data?.instructions ?? "";
  const [text, setText] = useState(saved);
  useEffect(() => {
    if (open) setText(saved);
  }, [open, saved]);
  if (!open) return null;
  const editable = query.data?.canEdit ?? (can(org, "configure") || can(org, "manage_agents"));
  const tooLong = overLimit(text, limit);
  const save = () => {
    if (!editable || tooLong) return;
    const cleaned = text.trim();
    if (cleaned === saved) return onClose();
    set.mutate(cleaned, {
      onSuccess: () => {
        toast.show(t("commonInstructions.saved"));
        onClose();
      },
      onError: () => toast.show(t("commonInstructions.saveFailed"), "error"),
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t("commonInstructions.title")}
      description={t("commonInstructions.help")}
      closeLabel={t("common.close")}
      width={560}
    >
      <Locked when={set.isPending}>
        <DialogBody>
          <Field label={t("commonInstructions.shortTitle")} id="dialog-common-instructions">
            <Textarea
              rows={8}
              limit={limit}
              value={text}
              onChange={(e) => setText(e.target.value)}
              readOnly={!editable}
              autoFocus={editable}
              placeholder={t("commonInstructions.placeholder")}
            />
          </Field>
          {!editable && (
            <SettingNote icon="lock" quiet>
              {t("commonInstructions.readOnly")}
            </SettingNote>
          )}
        </DialogBody>
      </Locked>
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          {t(editable ? "common.cancel" : "common.close")}
        </Button>
        {editable && (
          <Button type="button" variant="primary" disabled={tooLong} loading={set.isPending} onClick={save}>
            {t("common.save")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
