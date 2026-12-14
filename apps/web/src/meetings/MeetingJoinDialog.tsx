import { useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Dialog, DialogBody, DialogFooter, Field, Input } from "@talos/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/**
 * Dialog opened from a conversation's menu or Settings › Voice to send `TALOS Notes`
 * directly into a Google Meet or Microsoft Teams call (docs/adr/doug-0126-meeting-bot.md).
 */
export function MeetingJoinDialog({ channelId, onClose }: { channelId?: string; onClose: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const qc = useQueryClient();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  const join = useMutation({
    mutationFn: () =>
      api.meetings!.join(org.id, {
        meetingUrl: url.trim(),
        title: title.trim() || undefined,
        channelId,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["meetings", org.id] });
      onClose();
    },
    onError: (e) => setError(errorText(t, e)),
  });

  const ready = /^https:\/\/(meet\.google\.com|teams\.live\.com|teams\.microsoft\.com)\//i.test(url.trim());

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
      title={t("meetings.join.title")}
      description={
        <Trans i18nKey="meetings.join.description" components={{ code: <code className="ac-inlinecode" /> }} />
      }
      closeLabel={t("common.close")}
      width={480}
    >
      <DialogBody>
        <Field label={t("meetings.join.url")} error={error ?? undefined}>
          <Input
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
            placeholder="https://meet.google.com/abc-defg-hij"
            autoFocus
          />
        </Field>
        <Field label={t("meetings.join.name")}>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("meetings.join.namePlaceholder")}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={!ready} loading={join.isPending} onClick={() => join.mutate()}>
          {t("meetings.join.submit")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
