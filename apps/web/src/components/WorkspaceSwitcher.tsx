import type { ApiClient } from "@talos/client";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { DougLogoImage, Icon } from "@talos/ui/boot";
import type { TFunction } from "i18next";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { switchAccount } from "@/lib/accounts";
import { useAfterBoot } from "@/lib/after-boot";
import { desktopServerWindows, inDesktopApp } from "@/lib/desktop-env";
import { startWorkspaceSwitch } from "@/lib/workspace-switch";
import type { WorkspaceGroup } from "@/lib/workspaces";
import { OrgMark, PersonAvatar } from "./ProfilePhotoView";

const LazySidebarMarkPresence = lazy(() =>
  import("./SidebarMarkPresence").then((m) => ({ default: m.SidebarMarkPresence })),
);
const LazyWorkspaceSwitcherMenu = lazy(() =>
  import("./WorkspaceSwitcherMenu").then((m) => ({ default: m.WorkspaceSwitcherMenu })),
);

/**
 * A workspace in your lists of them (ADR 0159): a personal one of yours is you, by your photo and your name, as its
 * sidebar shows you; with more than one, your photo and each one's own name (the same name on each would tell them
 * apart by nothing). Any other (a team's, or a personal one shared with you, whose face would be someone else's) by its
 * mark and its name.
 */
export function useWorkspaceLook() {
  const { me } = useOrg();
  const mine = (id: string) => {
    const o = me.organizations.find((m) => m.id === id);
    return o !== undefined && isPersonal(o) && o.role === "owner";
  };
  const several = me.organizations.filter((o) => mine(o.id)).length > 1;
  return (o: { id: string; name: string; logo?: string | null }, face: "sm" | "md", mark: number) =>
    mine(o.id)
      ? {
          leading: <PersonAvatar name={me.user.name} imageUrl={me.user.image} size={face} />,
          name: several ? o.name : me.user.name,
          sub: null,
          personal: true,
        }
      : { leading: <OrgMark logo={o.logo} name={o.name} size={mark} />, name: o.name, sub: null, personal: false };
}

/**
 * Opens a workspace that isn't the open account's: another account of this browser on this server (the browser moves
 * to it, ADR 0183), or another server of the desktop app (the window goes there, as the account it belongs to).
 */
export function openElsewhere(api: ApiClient, g: WorkspaceGroup, orgId: string, name: string, t: TFunction) {
  if (g.sameServer && g.account) {
    void announceSwitch(name, orgId, t);
    void switchAccount(api, g.account.userId, `/org/${orgId}`).catch(() => {});
    return;
  }
  // Another server, in an app that keeps a window per server: that server's own window opens or comes forward, and
  // this one stays as it is, with no curtain and no note for a load that doesn't happen here (ADR doug-0156).
  if (desktopServerWindows()) {
    void import("@/lib/desktop")
      .then(({ thisMac }) => thisMac.openWorkspace(g.server, orgId, g.account?.userId))
      .catch(() => {});
    return;
  }
  // Another server of the desktop app: its cover says it over the load (the note first, then the move).
  void announceSwitch(name, orgId, t, false).finally(() =>
    import("@/lib/desktop")
      .then(({ thisMac }) => thisMac.openWorkspace(g.server, orgId, g.account?.userId))
      .catch(() => {}),
  );
}

/**
 * A switch that loads the page again says so through the load (docs/adr/doug-0060-animations.md, addendum
 * 2026-11-29): the curtain now, a note the next page of this server picks up (`sameServer`), and in the desktop app the
 * words its cover shows over the load (an older app refuses them: its cover opens as usual).
 */
export function announceSwitch(name: string, orgId: string | null, t: TFunction, sameServer = true): Promise<unknown> {
  const title = t("sky.switching");
  startWorkspaceSwitch(name, orgId, { reload: sameServer, title });
  return inDesktopApp()
    ? import("@/lib/desktop")
        .then(({ thisMac }) => thisMac.coverNote(title, t("sky.opening", { name })))
        .catch(() => {})
    : Promise.resolve();
}

/**
 * The brand's Doug (docs/adr/doug-0060-animations.md, addendum 2026-11-30): renders the still logo during boot, then
 * defers mounting `SidebarMarkPresence` (`usePresence` / `DougNap`) until the first screen is up (`useAfterBoot`).
 */
export function SidebarMark({ size, className }: { size?: number; className?: string }) {
  const presenceReady = useAfterBoot();
  const fallback = size ? <DougLogoImage size={size} className={className} label="" /> : <DougLogoImage fill />;
  if (!presenceReady) return fallback;
  return (
    <Suspense fallback={fallback}>
      <LazySidebarMarkPresence size={size} className={className} />
    </Suspense>
  );
}

/**
 * The workspace switcher on top of a team's sidebar (docs/adr/doug-0055-redesign-vidro.md): the mock's brand block, the
 * logo with the product's name over the workspace's ("TALOS / Estúdio Farol"), "TALOS · N workspaces" in its tip;
 * at a desk's width it has no plate until hovered (vidro.css `.vd-wspill--brand`). A click lists every workspace of
 * every account signed in here (their unread counts, the current one checked) and "Adicionar workspace ou entrar em
 * outra conta". The workspace's own menu (invite, members, settings) stays on the person's menu at the foot. In the
 * desktop app it sits in the title bar instead (`bar`: one line, the logo smaller; DesktopTitleBar.tsx), and at a
 * phone's width in its top bar (`phone`, the approved v6 phone header: the name with its chevron over the brand, no
 * plate; NavDrawer.tsx's `ShellBar`).
 */
export function WorkspaceSwitcher({
  brand,
  bar = false,
  phone = false,
}: {
  brand: string;
  bar?: boolean;
  phone?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const [open, setOpen] = useState(false);
  const [everOpen, setEverOpen] = useState(false);
  const line =
    bar || phone
      ? undefined
      : t("places.workspaces.line", {
          brand,
          count: me.organizations.length,
          n: new Intl.NumberFormat(i18n.language).format(me.organizations.length),
        });
  const trigger = (
    <button
      type="button"
      className={bar ? "vd-wspill vd-wspill--bar" : phone ? "vd-wspill vd-wspill--phone" : "vd-wspill vd-wspill--brand"}
      aria-label={t("shell.workspaceMenuOf", { name: org.name })}
      aria-haspopup="dialog"
      title={line}
      onClick={
        !everOpen
          ? () => {
              setEverOpen(true);
              setOpen(true);
            }
          : undefined
      }
    >
      <SidebarMark size={bar ? 22 : phone ? 34 : 30} className="sidebar__brand-logo" />
      {bar || phone ? (
        <span className="vd-wspill__text">
          <b>
            {/* Its own box on the phone, so a long name gives way before the chevron does. */}
            {phone ? <span className="vd-wspill__name">{org.name}</span> : org.name}
            {phone && <Icon name="chevronDown" size={14} className="vd-wspill__chev" />}
          </b>
          {phone && <small>{brand}</small>}
        </span>
      ) : (
        <span className="vd-wspill__text">
          <b>{brand}</b>
          <small>{org.name}</small>
        </span>
      )}
      {!phone && <Icon name="chevronDown" size={14} className="vd-wspill__chev" />}
    </button>
  );
  if (!everOpen) return trigger;
  return (
    <Suspense fallback={trigger}>
      <LazyWorkspaceSwitcherMenu
        open={open}
        onOpenChange={(next) => {
          if (next) setEverOpen(true);
          setOpen(next);
        }}
        label={t("places.workspaces.title")}
        trigger={trigger}
      />
    </Suspense>
  );
}
