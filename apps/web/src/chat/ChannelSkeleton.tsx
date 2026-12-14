import { cx, Skeleton, SkeletonConversationRows, SkeletonGroup } from "@talos/ui/boot";
import { useTranslation } from "react-i18next";
import { NavToggle } from "@/components/nav-id";

// Its own module, not the conversation's: a page change shows it while the conversation's code still loads (the
// router's pending page, components/PagePending.tsx), so it must not bring that code with it.
/**
 * The whole conversation loading (header, messages, composer) with the real layout, so nothing jumps when it
 * arrives: the header's one row (a thread's in the panel), the same message rows the conversation shows while its
 * messages load, and the composer's box at its resting height (its text line and its toolbar, no bar in it).
 */
export function ChannelSkeleton({
  thread,
  panel,
  dm,
  delayMs,
}: {
  /** Shown at once (0) when the wait already lasted: the router's pending page comes after its own delay. */
  delayMs?: number;
  thread?: boolean;
  panel?: boolean;
  /** A DM's header: the face (an agent's square, a person's circle), the name and its line, the computer. */
  dm?: "agent" | "person";
} = {}) {
  const { t } = useTranslation();
  const Tag = panel ? "section" : "main";
  return (
    <Tag className={cx("shell__main shell__main--chat", panel && "thread-panel__chat")}>
      <SkeletonGroup label={t("common.loadingMessages")} className="channel__skeleton" delayMs={delayMs}>
        {dm ? (
          <header className="channel__header">
            <NavToggle />
            <Skeleton shape={dm === "agent" ? "square" : "circle"} width={36} height={36} />
            <div className="thread-head__text">
              <span className="channel__skeleton-title">
                <Skeleton width={140} height={14} />
              </span>
              <span className="channel__skeleton-meta">
                <Skeleton width={220} height={10} />
              </span>
            </div>
            {dm === "agent" && <Skeleton shape="block" width={88} height={28} />}
          </header>
        ) : thread ? (
          // `ThreadHeader`: back to the channel (as a page), who, the title and its line, ⋯ (and, in the panel,
          // full screen and close).
          <header className={cx("channel__header thread-head", panel && "thread-head--panel")}>
            {!panel && (
              <>
                <NavToggle />
                <Skeleton shape="block" width={28} height={28} />
              </>
            )}
            <span className="thread-head__who">
              <Skeleton shape="circle" width={24} height={24} />
            </span>
            <div className="thread-head__text">
              <span className="channel__skeleton-title">
                <Skeleton width={180} height={14} />
              </span>
              <span className="channel__skeleton-meta">
                <Skeleton width={140} height={10} />
              </span>
            </div>
            {(panel ? [0, 1, 2] : [0]).map((i) => (
              <Skeleton key={i} shape="block" width={28} height={28} />
            ))}
          </header>
        ) : (
          // `ChannelHeader`'s rows: the # and the name on its line, the glyphs after them.
          <header className="channel__header">
            <NavToggle />
            <div className="ac-actline channel__line">
              <div className="channel__head-text">
                <span className="channel__title">
                  <span className="channel__skeleton-title">
                    <Skeleton shape="block" width={20} height={20} />
                  </span>
                  <span className="channel__skeleton-title">
                    <Skeleton width={140} height={14} />
                  </span>
                </span>
              </div>
              <div className="channel__acts">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} shape="block" width={20} height={20} />
                ))}
              </div>
            </div>
          </header>
        )}
        <div className="channel__messages">
          <div className="channel__spacer" aria-hidden="true" />
          <SkeletonConversationRows />
        </div>
        <div className="channel__composer">
          <div className="ac-composer channel__composer-skeleton" aria-hidden="true">
            <span className="channel__composer-skeleton-line" />
            <div className="ac-composer__tools">
              <Skeleton shape="block" className="channel__composer-skeleton-send" />
            </div>
          </div>
        </div>
      </SkeletonGroup>
    </Tag>
  );
}
