import { Skeleton, SkeletonCard, SkeletonGroup } from "@talos/ui/boot";
import { useTranslation } from "react-i18next";

/** A page loading: a title bar and a few rows (keeps the page layout). */
export function LoadingPage({ rows = 4, delayMs }: { rows?: number; delayMs?: number }) {
  const { t } = useTranslation();
  return (
    <SkeletonGroup label={t("common.loadingPage")} className="loading-page" delayMs={delayMs}>
      <Skeleton width={220} height={24} />
      <Skeleton width="50%" />
      <div className="loading-page__rows">
        {Array.from({ length: rows }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
          <SkeletonCard key={i} seed={i} lines={1} />
        ))}
      </div>
    </SkeletonGroup>
  );
}
