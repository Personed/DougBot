import { type MemoryReviewInterval, type SkillLearningMode, useMemoryReview, useSetMemoryReview } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { Card, CardHeader, Field, Segmented, SettingNote } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const INTERVAL_VALUES: readonly MemoryReviewInterval[] = [10, 20, 40, 0];
const SKILL_VALUES: readonly SkillLearningMode[] = ["automatic", "ask", "off"];

/**
 * Settings card for the single background memory & skill reviewer (docs/adr/doug-0096-memory-reviewer.md).
 * Readable by anyone who configures the workspace, editable by owners and administrators.
 */
export function MemoryReviewCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const view = useMemoryReview(org.id, can(org, "configure")).data;
  const set = useSetMemoryReview(org.id);
  const toast = useToast();
  if (!view) return null;

  const failed = () => toast.show(t("memoryReview.failed"), "error");
  const title = t("memoryReview.title");
  const intervalLabel = t("memoryReview.intervalLabel");
  const skillLabel = t("memoryReview.skillLearningLabel");

  const intervalText: Record<MemoryReviewInterval, string> = {
    10: t("memoryReview.interval10"),
    20: t("memoryReview.interval20"),
    40: t("memoryReview.interval40"),
    0: t("memoryReview.intervalOff"),
  };

  const skillText: Record<SkillLearningMode, string> = {
    automatic: t("memoryReview.skillAutomatic"),
    ask: t("memoryReview.skillAsk"),
    off: t("memoryReview.skillOff"),
  };

  return (
    <Card aria-labelledby="sec-memory-review">
      <CardHeader
        id="sec-memory-review"
        icon="book"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t("memoryReview.help") }}
      />
      <Field
        group
        label={intervalLabel}
        hint={{ name: t("common.about", { label: intervalLabel }), text: t("memoryReview.intervalHelp") }}
      >
        <Segmented
          block
          label={intervalLabel}
          value={String(view.interval)}
          disabled={!view.canEdit || set.isPending}
          onValueChange={(next) => set.mutate({ interval: Number(next) as MemoryReviewInterval }, { onError: failed })}
          options={INTERVAL_VALUES.map((v) => ({ value: String(v), label: intervalText[v] }))}
        />
      </Field>
      <Field
        group
        label={skillLabel}
        hint={{ name: t("common.about", { label: skillLabel }), text: t("memoryReview.skillLearningHelp") }}
      >
        <Segmented
          block
          label={skillLabel}
          value={view.skillLearning}
          disabled={!view.canEdit || set.isPending}
          onValueChange={(next) => set.mutate({ skillLearning: next as SkillLearningMode }, { onError: failed })}
          options={SKILL_VALUES.map((v) => ({ value: v, label: skillText[v] }))}
        />
      </Field>
      {!view.canEdit && (
        <SettingNote icon="lock" quiet>
          {t("memoryReview.adminsOnly")}
        </SettingNote>
      )}
    </Card>
  );
}
