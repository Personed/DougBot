import { Skeleton, SkeletonGroup } from "@talos/ui/boot";
import { useTranslation } from "react-i18next";

/** Placeholder widths for the loading rows: varied but stable, so they don't look stamped. */
export const GHOST_NAMES = ["58%", "72%", "46%", "64%", "52%"];
const GHOST_LINES = ["84%", "66%", "78%", "58%", "70%"];

/**
 * The conversations still on their way: the Doug's line and five rows shaped and spaced as the real ones (a 52 tile in
 * a line of 68, 44 faces in rows of 60, the words on one edge), so what arrives takes their places without a jump.
 */
export function ConversationsLoading() {
  const { t } = useTranslation();
  return (
    <SkeletonGroup label={t("common.loadingList")}>
      <ConversationsGhost />
    </SkeletonGroup>
  );
}

/** The shapes alone, for a loading group of their own or inside a larger one (the workspace's, `ShellGhost`). */
export function ConversationsGhost() {
  return (
    <span className="lab-side__loading">
      <span className="lab-side__doug">
        <Skeleton shape="block" width={52} height={52} className="lab-side__ghost-tile" />
        <span className="lab-side__ghost-text">
          <Skeleton width={56} />
          <Skeleton width="76%" />
        </span>
      </span>
      <span className="lab-side__list">
        {GHOST_NAMES.map((name, i) => (
          <span key={name} className="lab-side__row">
            <Skeleton shape="circle" width={44} height={44} />
            <span className="lab-side__ghost-text">
              <Skeleton width={name} />
              <Skeleton width={GHOST_LINES[i]} />
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}
