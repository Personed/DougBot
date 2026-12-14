import { type Message, type ReportReason, useReportMessage } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { REPORT_NOTE_MAX, REPORT_REASONS } from "@talos/client/lib/safety";
import { Button, Dialog, DialogBody, DialogFooter, Field, Locked, RadioCard, RadioGroup, Textarea } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { useOrg } from "./org-context";

/** The reason's words (`safety.reasons.*`): the server's `harmful_ai` is `harmfulAi` there. */
const reasonKey = (reason: ReportReason) => (reason === "harmful_ai" ? "harmfulAi" : reason);

/**
 * "Denunciar" on a message, a person's or an agent's (docs/adr/doug-0120-report-and-block.md): a reason from a short
 * list and an optional note. The workspace's administrators and whoever runs the server read it.
 */
export function ReportMessageDialog({
  open,
  onOpenChange,
  message,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  message: Pick<Message, "id" | "channelId">;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const report = useReportMessage(org.id);
  const [reason, setReason] = useState<ReportReason | "">("");
  const [note, setNote] = useState("");
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setReason("");
      setNote("");
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={t("safety.reportTitle")}
      closeLabel={t("common.close")}
      unsaved={note.trim() !== ""}
      width={480}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason) return;
          report.mutate(
            {
              channelId: message.channelId,
              messageId: message.id,
              reason,
              ...(note.trim() ? { note: note.trim() } : {}),
            },
            {
              onSuccess: ({ reported }) => {
                toast.show(t(reported ? "safety.sent" : "safety.alreadySent"));
                close(false);
              },
              onError: (error) => toast.show(errorText(t, error), "error"),
            },
          );
        }}
      >
        <Locked when={report.isPending}>
          <DialogBody>
            <p>{t("safety.reportIntro")}</p>
            <RadioGroup
              value={reason}
              onValueChange={setReason}
              aria-label={t("safety.reasonLabel")}
              style={{ display: "grid", gap: 8 }}
            >
              {REPORT_REASONS.map((r) => (
                <RadioCard
                  key={r}
                  value={r}
                  id={`report-${message.id}-${r}`}
                  checked={reason === r}
                  title={t(`safety.reasons.${reasonKey(r)}`)}
                />
              ))}
            </RadioGroup>
            <Field label={t("safety.noteLabel")} id={`report-note-${message.id}`}>
              <Textarea
                rows={3}
                value={note}
                maxLength={REPORT_NOTE_MAX}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("safety.notePlaceholder")}
              />
            </Field>
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button onClick={() => close(false)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!reason || report.isPending} loading={report.isPending}>
            {t("safety.send")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
