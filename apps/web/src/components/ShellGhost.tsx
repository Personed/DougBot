/*
 * The workspace loading in the desktop app (docs/adr/doug-0055-redesign-vidro.md, "Abrir leve"): the app's cover has
 * already played the opening (apps/desktop launch.ts), so under it the page is laid out as the workspace will stay,
 * with the shell's own classes (the rail, conversations when relevant, the page) and shapes where their contents go. The cover
 * thins into this, and the workspace takes its places without a jump (`ghostOnScreen`, `.shell[data-arrives]`). One
 * Doug per opening, not two, and nothing moves while it waits but three passes of the skeletons' sheen.
 */
import { labShape, useMe } from "@talos/client/boot";
import { membershipIn } from "@talos/client/lib/guards";
import { Skeleton, SkeletonGroup } from "@talos/ui/boot";
import { useParams, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { DesktopDragStrip } from "@/components/DesktopWindow";
import { ConversationsGhost } from "@/components/lab/ConversationsGhost";
import { conversationPath, secondaryPath, useSidebarCollapsed } from "@/components/shell-events";
import { inDesktopApp } from "@/lib/desktop-env";

let ghostsOnScreen = 0;

/** The workspace's skeleton is on screen: the workspace replacing it arrives over its shapes (`data-arrives`). */
export const ghostOnScreen = () => ghostsOnScreen > 0;

/** The rail's two groups: the pages, then the notifications, settings and the person. */
const RAIL_PAGES = ["home", "conversations", "decisions", "issues", "review", "drive", "tools", "more"];
/** The title bar's pill: the sidebar, back, forward and Agora. */
const NAV_BUTTONS = ["sidebar", "back", "forward", "agora"];
const RAIL_END = ["settings", "bell", "me"];

/** Whether the workspace opens in the lab's shape: what the saved person says, else the default (everyone's). */
function useLabShape() {
  const me = useMe().data;
  const { orgId } = useParams({ strict: false }) as { orgId?: string };
  const membership = me && orgId ? membershipIn(me, orgId) : null;
  return membership ? labShape(membership) : true;
}

export function ShellGhost() {
  const { t } = useTranslation();
  const lab = useLabShape();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const [collapsed] = useSidebarCollapsed();
  const conversation = conversationPath(path);
  const wide = !conversation && !secondaryPath(path) && !collapsed;
  // The lab's layout is keyed on `<html data-shape>` (org.$orgId.tsx sets it): set before this paints. Left in place
  // when it goes, for the workspace that follows to keep (removing it would paint one frame of the other shape).
  useLayoutEffect(() => {
    if (lab) document.documentElement.dataset.shape = "lab";
  }, [lab]);
  useEffect(() => {
    ghostsOnScreen += 1;
    return () => {
      ghostsOnScreen -= 1;
      // Not a workspace after all (the onboarding, a sign-in): the shape goes with it.
      setTimeout(() => {
        if (!document.querySelector(".shell")) delete document.documentElement.dataset.shape;
      }, 100);
    };
  }, []);

  if (!lab) {
    return (
      <SkeletonGroup label={t("sky.boot")} delayMs={0} className="shell-ghost shell-ghost--plain">
        <DesktopDragStrip />
        <span className="shell-ghost__side">
          <Skeleton width="60%" height={20} />
          <Skeleton width="100%" height={36} />
          <Skeleton width="80%" />
          <Skeleton width="70%" />
          <Skeleton width="76%" />
        </span>
        <span className="shell-ghost__main">
          <Skeleton width={220} height={24} />
          <Skeleton width="50%" />
        </span>
      </SkeletonGroup>
    );
  }

  const desktop = inDesktopApp();
  return (
    <>
      {desktop && (
        <div className="titlebar shell-ghost__bar" aria-hidden="true" data-tauri-drag-region="deep">
          <div className="titlebar__start" data-tauri-drag-region="deep">
            {/* The bar's pill (sidebar, back, forward, Agora) at its size, its buttons still empty. */}
            <div className="titlebar__nav">
              {NAV_BUTTONS.map((id) => (
                <span key={id} className="shell-ghost__nav-button" />
              ))}
            </div>
          </div>
        </div>
      )}
      <SkeletonGroup label={t("sky.boot")} delayMs={0} className="shell shell-ghost">
        <div className="lab-rail" data-wide={wide || undefined} aria-hidden="true">
          <span className="lab-rail__group">
            {RAIL_PAGES.map((id) => (
              <span key={id} className="lab-rail__button">
                <Skeleton shape="circle" width="var(--rail-icon)" height="var(--rail-icon)" />
                {wide && (
                  <span className="workspace-label">
                    <Skeleton width="65%" />
                  </span>
                )}
              </span>
            ))}
          </span>
          <span className="lab-rail__group lab-rail__end">
            {RAIL_END.map((id) => (
              <span key={id} className="lab-rail__button">
                <Skeleton shape="circle" width="var(--rail-icon)" height="var(--rail-icon)" />
                {wide && (
                  <span className="workspace-label">
                    <Skeleton width="65%" />
                  </span>
                )}
              </span>
            ))}
          </span>
        </div>
        {conversation && (
          <div className="sidebar lab-side" aria-hidden="true">
            <span className="lab-side__top">
              <Skeleton shape="block" width={24} height={24} className="shell-ghost__mark" />
              <Skeleton width={112} height={14} />
            </span>
            <span className="lab-side__tabs">
              <Skeleton width={28} height={12} />
              <Skeleton width={52} height={12} />
            </span>
            <div className="lab-side__scroll">
              <ConversationsGhost />
            </div>
          </div>
        )}
        <div className="shell__work">
          <div className="shell__pages shell-ghost__page">
            <Skeleton width={200} height={24} />
            <Skeleton width={260} />
          </div>
        </div>
      </SkeletonGroup>
    </>
  );
}
