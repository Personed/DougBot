import { type Message, type ReportReason, useReportMessage } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { REPORT_NOTE_MAX, REPORT_REASONS } from "@talos/client/lib/safety";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import { Button, Icon, Locked, Text, useToast } from "@/ui";
import { useColors, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { ActionList, errorHaptic, successHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { TextArea } from "../shared/TextArea";

/** The reason's words (`safety.reasons.*`): the server's `harmful_ai` is `harmfulAi` there. */
const reasonKey = (reason: ReportReason) => (reason === "harmful_ai" ? "harmfulAi" : reason);

/**
 * "Denunciar" on a message, a person's or an agent's (docs/adr/doug-0120-report-and-block.md; Apple's guideline 1.2 and
 * Google Play's policy for AI-generated content): a reason from a short list and an optional note.
 */
export function ReportSheet({ message }: { message: Pick<Message, "id" | "channelId"> }) {
  const { t } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const sheet = useSheet();
  const orgId = useOrgId();
  const report = useReportMessage(orgId);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const send = () => {
    if (!reason || report.isPending) return;
    report.mutate(
      { channelId: message.channelId, messageId: message.id, reason, ...(note.trim() ? { note: note.trim() } : {}) },
      {
        onSuccess: ({ reported }) => {
          successHaptic();
          sheet.close();
          toast({ title: t(reported ? "safety.sent" : "safety.alreadySent"), icon: "flag" });
        },
        onError: (e) => {
          errorHaptic();
          toast({ title: errorText(t, e), icon: "x" });
        },
      },
    );
  };
  return (
    <>
      <SheetTitle title={t("safety.reportTitle")} subtitle={t("safety.reportIntro")} />
      <Locked when={report.isPending} style={styles.fields}>
        <ActionList
          items={REPORT_REASONS.map((r) => ({
            key: r,
            label: t(`safety.reasons.${reasonKey(r)}`),
            trailing: reason === r ? <Icon name="check" size={18} color={c.greenText} /> : null,
            onPress: () => setReason(r),
          }))}
        />
        <Text variant="small" tone="muted">
          {t("safety.noteLabel")}
        </Text>
        <TextArea
          value={note}
          onChangeText={setNote}
          placeholder={t("safety.notePlaceholder")}
          accessibilityLabel={t("safety.noteLabel")}
          maxLength={REPORT_NOTE_MAX}
          minHeight={72}
        />
      </Locked>
      <Button
        variant="primary"
        wide
        label={t("safety.send")}
        loading={report.isPending}
        disabled={!reason}
        onPress={send}
      />
    </>
  );
}

const styles = StyleSheet.create({ fields: { gap: 12 } });
