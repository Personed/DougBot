import type { MeetingFollowUpDraft } from "@talos/client";
import { useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Dialog, DialogBody, DialogFooter, Field, Input, Segmented, Textarea } from "@talos/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

type Channel = "email" | "whatsapp";

/**
 * "Gerar follow-up" (docs/adr/doug-0127-meetings-hub.md, phase 2): a draft from the minutes, for an email or a WhatsApp
 * message, edited here and copied. Nothing is sent from this dialog.
 */
export function FollowUpDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const toast = useToast();
  const [channel, setChannel] = useState<Channel>("email");
  const [recipient, setRecipient] = useState("");
  const [draft, setDraft] = useState<MeetingFollowUpDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const make = useMutation({
    mutationFn: () =>
      api.meetings!.followUp!(org.id, sessionId, { channel, recipientHint: recipient.trim() || undefined }),
    onSuccess: (next) => {
      setError(null);
      setDraft(next);
    },
    onError: (e) => setError(errorText(t, e)),
  });

  const copy = async () => {
    if (!draft) return;
    const text = draft.subject ? `${draft.subject}\n\n${draft.body}` : draft.body;
    try {
      await navigator.clipboard.writeText(text);
      toast.show(
        channel === "email" ? t("meetings.hub.followUp.emailCopied") : t("meetings.hub.followUp.messageCopied"),
      );
    } catch {
      toast.show(t("meetings.hub.followUp.copyFailed"), "error");
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("meetings.hub.summary.followUp")}
      description={t("meetings.hub.followUp.description")}
      closeLabel={t("common.close")}
      width={560}
    >
      <DialogBody>
        <div className="mh-form__row">
          <Field label={t("meetings.hub.followUp.channel")} group>
            <Segmented
              label={t("meetings.hub.followUp.channel")}
              value={channel}
              onValueChange={(v) => {
                setChannel(v);
                setDraft(null);
              }}
              options={[
                { value: "email", label: t("meetings.hub.followUp.email") },
                { value: "whatsapp", label: "WhatsApp" },
              ]}
            />
          </Field>
          <Field label={t("meetings.hub.followUp.to")}>
            <Input
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder={t("meetings.hub.followUp.toPlaceholder")}
            />
          </Field>
        </div>
        {draft && (
          <>
            {draft.subject !== null && (
              <Field label={t("meetings.hub.followUp.subject")}>
                <Input value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
              </Field>
            )}
            <Field label={t("meetings.hub.followUp.message")}>
              <Textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={12} />
            </Field>
          </>
        )}
        {error && (
          <p className="mh-error" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.close")}</Button>
        {draft ? (
          <>
            <Button icon="refresh" loading={make.isPending} onClick={() => make.mutate()}>
              {t("meetings.hub.followUp.again")}
            </Button>
            <Button variant="primary" icon="copy" onClick={copy}>
              {t("common.copy")}
            </Button>
          </>
        ) : (
          <Button variant="primary" loading={make.isPending} onClick={() => make.mutate()}>
            {t("meetings.hub.followUp.generate")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
