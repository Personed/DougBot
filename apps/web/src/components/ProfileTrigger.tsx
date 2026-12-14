import type { Actor } from "@talos/client";
import { Popover, useHoverCard } from "@talos/ui";
import { lazy, type ReactNode, type RefObject, Suspense, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import type { MenuEntry } from "@/lib/context-menu";
import { entityMenu } from "@/lib/entity-menu";
import { useAgentMenu, usePersonMenu } from "./entity-menus";

const LazyAgentCard = lazy(() => import("./ProfileCard").then((m) => ({ default: m.AgentCard })));
const LazyPersonCard = lazy(() => import("./ProfileCard").then((m) => ({ default: m.PersonCard })));

/** Hover delay before the card opens (mouse and pen only; touch opens on tap). */
export const HOVER_OPEN_MS = 400;

/**
 * Wraps an avatar, author name or mention so it opens the profile card:
 * click, Enter/Space, or ~400 ms of hover with a mouse. Never on touch hover.
 */
export function ProfileTrigger({
  actor,
  label,
  children,
  className,
  decorative,
  describedBy,
  side = "bottom",
}: {
  actor: Actor;
  /** Accessible name of the button ("Perfil de Ada"). */
  label: string;
  /** The id of what the button shows, read after its name (a members row: presence, line, chips). */
  describedBy?: string;
  children: ReactNode;
  className?: string;
  /** A second trigger next to a focusable one (the avatar beside the name): mouse only. */
  decorative?: boolean;
  /** Where the card opens: the members column opens it to its left. */
  side?: "bottom" | "left";
}) {
  const { t } = useTranslation();
  // Hover leaves the focus where it is (the box someone types in), a press or a key brings it in.
  const card = useHoverCard(HOVER_OPEN_MS);
  const button = useRef<HTMLButtonElement>(null);
  // The trigger takes the focus before the card goes: what opens from the card (the agent's panel) gives it back there.
  const leave = () => {
    if (document.activeElement?.closest(".mcard__frame")) button.current?.focus();
    card.close();
  };
  // The right click's entries come from a builder mounted the first time they are asked for, at once (`flushSync`):
  // its hooks (the directory, conversations, pins, live runs…) cost every trigger on every render, and a conversation
  // draws two triggers a message, nearly all of them never right-clicked.
  const [menuWanted, setMenuWanted] = useState(false);
  const build = useRef<(() => MenuEntry[]) | null>(null);
  const menu = entityMenu(() => {
    if (!build.current) flushSync(() => setMenuWanted(true));
    return build.current?.() ?? [];
  });
  return (
    <>
      {menuWanted && <ProfileMenuBuilder actor={actor} build={build} openCard={() => button.current?.click()} />}
      <Popover
        hover={card}
        label={t("profile.cardLabel")}
        side={side}
        className={`profile-card mcard mcard--${actor.type}`}
        trigger={
          <button
            ref={button}
            type="button"
            {...menu}
            className={className ? `profile-trigger ${className}` : "profile-trigger"}
            aria-label={label}
            aria-describedby={describedBy}
            aria-haspopup="dialog"
            tabIndex={decorative ? -1 : undefined}
            aria-hidden={decorative || undefined}
          >
            {children}
          </button>
        }
      >
        {card.open && (
          // A press inside a card the pointer opened keeps it (its menus and pickers open outside it).
          <div className="mcard__frame" onPointerDownCapture={() => card.open === "hover" && card.onOpenChange(true)}>
            <Suspense fallback={null}>
              {actor.type === "agent" ? (
                <LazyAgentCard agentId={actor.id} onDone={leave} />
              ) : (
                <LazyPersonCard userId={actor.id} onDone={leave} />
              )}
            </Suspense>
          </div>
        )}
      </Popover>
    </>
  );
}

/** The entries of a trigger's right click, as the agent's or the person's menu has them (`ProfileTrigger`). */
function ProfileMenuBuilder({
  actor,
  build,
  openCard,
}: {
  actor: Actor;
  build: RefObject<(() => MenuEntry[]) | null>;
  openCard: () => void;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agentEntries = useAgentMenu();
  const personEntries = usePersonMenu();
  useLayoutEffect(() => {
    build.current = () => {
      if (actor.type === "agent") {
        const agent = dir.agentById.get(actor.id);
        return agent ? agentEntries(agent) : [];
      }
      const member = dir.memberById.get(actor.id);
      return member ? personEntries(member, openCard) : [];
    };
  });
  return null;
}
