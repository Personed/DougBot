import { type Approval, useApprovalsDeciding } from "@talos/client";
import {
  approvalDrafts,
  type DraftEntry,
  type DraftProblem,
  draftAddresses,
  draftEdits,
  draftProblems,
  editableOf,
  isDraftAddress,
  useApprovalDraft,
} from "@talos/client/lib/approval-draft";
import { approvalLetter, approvalLetterTo } from "@talos/client/lib/approval-words";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Button, Chip, IconButton, Locked, Sheet, Text, useFieldText, useTheme } from "@/ui";
import { useColors, useOrgId } from "../shared/hooks";
import { TextArea } from "../shared/TextArea";

/** What approving an edited message does: save a draft, post it, or send it. */
function editedKind(approval: Pick<Approval, "tool" | "email">): "save" | "publish" | "send" {
  if (approval.email?.verb === "draft" || /(^|_)draft(_|$)/i.test(approval.tool)) return "save";
  if (/message|send|reply|forward/i.test(approval.tool)) return "send";
  return /post|tweet|publish/i.test(approval.tool) ? "publish" : "send";
}

/** Button state and copy for an approval whose outbound message can be edited before sending. */
export function useMobileDraftButton(approval: Pick<Approval, "id" | "tool" | "email">) {
  const { t } = useTranslation();
  const entry = useApprovalDraft(approval.id);
  const edited = entry ? draftEdits(entry.editable, entry.values) !== undefined : false;
  const blocked = entry ? Object.keys(draftProblems(entry.editable, entry.values)).length > 0 : false;
  const kind = editedKind(approval);
  return {
    edited,
    blocked,
    label: t(`approval.draft.${kind}`),
    slideLabel: kind === "publish" ? t("approval.draft.slidePublish") : t("approval.draft.slideSend"),
  };
}

function recipientsLine(t: TFunction, approval: Approval) {
  const email = approval.email;
  if (email) {
    const to = [...email.to, ...email.cc].join(", ");
    return to ? t("approval.email.toList", { to }) : "";
  }
  const letter = approvalLetter(approval);
  if (letter) return approvalLetterTo(t, letter);
  const phone = approval.params.phone;
  return typeof phone === "string" && phone.trim() ? t("approval.email.toList", { to: phone.trim() }) : "";
}

function problemText(t: TFunction, problem: DraftProblem | undefined, entry: DraftEntry) {
  if (!problem) return undefined;
  const { editable, values } = entry;
  switch (problem) {
    case "body_required":
      return t("errors.approval.bodyRequired");
    case "body_long":
      return t("errors.approval.textTooLong", { max: editable.body.maxLength });
    case "subject_required":
      return t("errors.approval.subjectRequired");
    case "subject_long":
      return t("errors.approval.textTooLong", { max: editable.subject?.maxLength ?? 0 });
    case "bcc_many":
      return t("errors.approval.bccTooMany", { max: editable.bcc?.max ?? 0 });
    case "bcc_invalid":
      return t("errors.approval.bccInvalid", {
        value: draftAddresses(values.bcc).find((a) => !isDraftAddress(a)) ?? "",
      });
  }
}

/**
 * Editable preview + native solid bottom sheet for outbound approvals on mobile.
 * Keeping edits in the shared `approvalDrafts` store ensures Approve / SlideButton automatically submits them.
 */
export function ApprovalDraftPreview({
  approval,
  read,
  disabled = false,
}: {
  approval: Approval;
  read: ReactNode;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const { scheme } = useTheme();
  const deciding = useApprovalsDeciding(orgId, [approval.id]);
  const singleLineStyle = useFieldText("body");
  const [open, setOpen] = useState(false);

  const editable = editableOf(approval);
  const entry = useApprovalDraft(approval.id);
  if (!editable) return <>{read}</>;

  const edits = entry ? draftEdits(entry.editable, entry.values) : undefined;
  const problems = entry ? draftProblems(entry.editable, entry.values) : {};
  const blocked = Object.keys(problems).length > 0;
  const bodyError = problems.body ? problemText(t, problems.body, entry as DraftEntry) : undefined;
  const subjectError = problems.subject ? problemText(t, problems.subject, entry as DraftEntry) : undefined;
  const bccError = problems.bcc ? problemText(t, problems.bcc, entry as DraftEntry) : undefined;
  const to = recipientsLine(t, approval);

  const openEditor = () => {
    approvalDrafts.open(approval.id, editable);
    setOpen(true);
  };

  const set = (patch: Partial<DraftEntry["values"]>) => approvalDrafts.set(approval.id, patch);

  return (
    <View style={styles.wrap}>
      {edits && entry ? (
        <View style={[styles.editedCard, { backgroundColor: c.sunken, borderColor: c.line }]}>
          <View style={styles.editedHead}>
            <Chip icon="pen" label={t("approval.draft.edited")} tone="wait" />
          </View>
          {entry.values.subject ? (
            <Text variant="subhead" tone="ink" style={styles.bold} numberOfLines={2}>
              {entry.values.subject}
            </Text>
          ) : null}
          <Text variant="small" tone="ink2" numberOfLines={4}>
            {entry.values.body}
          </Text>
        </View>
      ) : (
        read
      )}

      <View style={styles.actionsRow}>
        <Button
          variant="secondary"
          size="sm"
          icon="pen"
          label={t("approval.draft.edit")}
          disabled={disabled || deciding}
          onPress={openEditor}
        />
        {edits ? (
          <Button
            variant="ghost"
            size="sm"
            label={t("approval.draft.cancel")}
            disabled={disabled || deciding}
            onPress={() => approvalDrafts.discard(approval.id)}
          />
        ) : null}
      </View>

      <Sheet open={open} onClose={() => setOpen(false)} solid>
        <View style={styles.sheetHead}>
          <Text variant="body" style={styles.sheetTitle}>
            {t("approval.draft.edit")}
          </Text>
          <View style={styles.sheetClose}>
            <IconButton icon="x" plate label={t("mobile.common.close")} onPress={() => setOpen(false)} />
          </View>
        </View>

        {entry ? (
          <Locked when={deciding}>
            <View style={styles.form}>
              {to ? (
                <Text variant="footnote" tone="muted">
                  {to}
                </Text>
              ) : null}

              {editable.from && editable.from.options.length > 0 ? (
                <View style={styles.fieldGroup}>
                  <Text variant="footnote" tone="muted" style={styles.label}>
                    {t("approval.draft.from")}
                  </Text>
                  <View style={styles.fromRow}>
                    {editable.from.options.map((addr) => {
                      const active = entry.values.from === addr;
                      return (
                        <Pressable
                          key={addr}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: active }}
                          onPress={() => set({ from: addr })}
                          style={[
                            styles.fromChip,
                            {
                              backgroundColor: active ? c.chosen : c.raised,
                              borderColor: active ? c.greenGlow : c.line,
                            },
                          ]}
                        >
                          <Text variant="footnote" tone="ink" numberOfLines={1}>
                            {addr}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {editable.bcc ? (
                <View style={styles.fieldGroup}>
                  <Text variant="footnote" tone="muted" style={styles.label}>
                    {t("approval.draft.bcc")}
                  </Text>
                  <TextInput
                    value={entry.values.bcc}
                    onChangeText={(bcc) => set({ bcc })}
                    placeholder={t("approval.draft.bccExample")}
                    placeholderTextColor={c.faint}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardAppearance={scheme}
                    accessibilityLabel={t("approval.draft.bcc")}
                    style={[
                      styles.input,
                      singleLineStyle,
                      {
                        backgroundColor: c.raised,
                        color: c.ink,
                        borderColor: bccError ? c.danger : c.line,
                      },
                    ]}
                  />
                  {bccError ? (
                    <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
                      {bccError}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {editable.subject ? (
                <View style={styles.fieldGroup}>
                  <Text variant="footnote" tone="muted" style={styles.label}>
                    {t("approval.draft.subject")}
                  </Text>
                  <TextInput
                    value={entry.values.subject}
                    onChangeText={(subject) => set({ subject })}
                    placeholderTextColor={c.faint}
                    keyboardAppearance={scheme}
                    accessibilityLabel={t("approval.draft.subject")}
                    style={[
                      styles.input,
                      singleLineStyle,
                      {
                        backgroundColor: c.raised,
                        color: c.ink,
                        borderColor: subjectError ? c.danger : c.line,
                      },
                    ]}
                  />
                  {subjectError ? (
                    <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
                      {subjectError}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.fieldGroup}>
                <Text variant="footnote" tone="muted" style={styles.label}>
                  {t("approval.draft.body")}
                </Text>
                <TextArea
                  value={entry.values.body}
                  onChangeText={(body) => set({ body })}
                  minHeight={132}
                  maxHeight={260}
                  limit={{ max: editable.body.maxLength }}
                  accessibilityLabel={t("approval.draft.body")}
                />
                {bodyError && problems.body === "body_required" ? (
                  <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
                    {bodyError}
                  </Text>
                ) : null}
              </View>

              <View style={styles.sheetFoot}>
                <View style={styles.half}>
                  <Button
                    variant="secondary"
                    wide
                    label={t("approval.draft.cancel")}
                    disabled={deciding}
                    onPress={() => {
                      approvalDrafts.discard(approval.id);
                      setOpen(false);
                    }}
                  />
                </View>
                <View style={styles.half}>
                  <Button
                    variant="primary"
                    wide
                    label={t("mobile.common.done")}
                    disabled={deciding || blocked}
                    onPress={() => setOpen(false)}
                  />
                </View>
              </View>
            </View>
          </Locked>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  editedCard: { gap: 4, padding: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  editedHead: { flexDirection: "row", alignItems: "center" },
  bold: { fontWeight: "600" },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  sheetHead: { height: 44, alignItems: "center", justifyContent: "center", marginTop: -8, marginBottom: 8 },
  sheetTitle: { fontWeight: "600" },
  sheetClose: { position: "absolute", right: 0, top: 0, bottom: 0, justifyContent: "center" },
  form: { gap: 16 },
  fieldGroup: { gap: 6 },
  label: { paddingHorizontal: 2 },
  fromRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  fromChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sheetFoot: { flexDirection: "row", gap: 8, marginTop: 4 },
  half: { flex: 1 },
});
