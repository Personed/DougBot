import { type EmojiPickerLabels, EmojiPickerPopover } from "@talos/ui/components/EmojiPicker";
import type { EmojiCategoryId } from "@talos/ui/emoji-data";
import type { TFunction } from "i18next";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";

const CATEGORY_IDS: readonly EmojiCategoryId[] = [
  "smileys",
  "people",
  "nature",
  "food",
  "activities",
  "travel",
  "objects",
  "symbols",
];

/** Builds translated labels for the emoji picker; evaluated only when the picker mounts. */
export function buildEmojiLabels(t: TFunction): EmojiPickerLabels {
  return {
    dialog: t("emoji.dialog"),
    search: t("emoji.search"),
    noResults: t("emoji.noResults"),
    recent: t("emoji.recent"),
    results: t("emoji.results"),
    categories: Object.fromEntries(CATEGORY_IDS.map((c) => [c, t(`emoji.categories.${c}`)])) as Record<
      EmojiCategoryId,
      string
    >,
  };
}

/** Lazy-loaded wrapper around `EmojiPickerPopover` so `emoji-data` and `emoji.*` i18n keys load on click only. */
export function ReactionsPopover({
  trigger,
  onPick,
  side,
  align,
  open,
  onOpenChange,
}: {
  trigger: ReactNode;
  onPick: (emoji: string) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const labels = useMemo(() => buildEmojiLabels(t), [t]);
  return (
    <EmojiPickerPopover
      open={open}
      onOpenChange={onOpenChange}
      labels={labels}
      onPick={onPick}
      side={side}
      align={align}
      trigger={trigger}
    />
  );
}
