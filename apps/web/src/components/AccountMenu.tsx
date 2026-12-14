import type { Availability, MemberPresence } from "@talos/client";
import { useAiAccounts, useApi, useAuthConfig, useMe } from "@talos/client";
import { workspaceNotes } from "@talos/client/lib/deletion";
import { AVAILABILITIES, presenceOfAvailability, statusEndNote } from "@talos/client/lib/presence";
import { setSupportCameFrom, supportContactOf } from "@talos/client/lib/support";
import {
  Avatar,
  CountChip,
  cx,
  Icon,
  Menu,
  MenuFace,
  MenuHeading,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  MenuSub,
  PresenceBadge,
} from "@talos/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { Fragment, lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { availabilityOf, personLine, usePersonPresence } from "@/hooks/usePresence";
import { useSignOut } from "@/hooks/useSignOut";
import { useWorkspaceGroups } from "@/hooks/useWorkspaceGroups";
import { switchAccount } from "@/lib/accounts";
import { onPhoneAsk, takePhoneAsk, thisMac } from "@/lib/desktop";
import { useOpenParam } from "@/lib/open-param";
import { ownPlanLines, planNearLimit, planWord } from "@/lib/plan-usage";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { offersNewWorkspace, type WorkspaceGroup } from "@/lib/workspaces";
import type { SettingsSection } from "@/pages/settings-sections";
import { COMPACT_QUERY, useMediaQuery } from "./NavDrawer";
import { useOrg } from "./org-context";
import { StatusLine } from "./Presence";
import { MyFace } from "./ProfilePhoto";
import { useSaveStatus } from "./save-status";
import { announceSwitch, openElsewhere, useWorkspaceLook } from "./WorkspaceSwitcher";

const LazyProviderLogo = lazy(() => import("@talos/ui").then((m) => ({ default: m.ProviderLogo })));

const LazyProfileDialog = lazy(() => import("./AccountSettings").then((m) => ({ default: m.ProfileDialog })));
const LazyEmailDialog = lazy(() => import("./AccountSettings").then((m) => ({ default: m.EmailDialog })));
const LazyChangeAvatarDialog = lazy(() => import("./AvatarBuilder").then((m) => ({ default: m.ChangeAvatarDialog })));
const LazySetStatusDialog = lazy(() => import("./StatusDialog").then((m) => ({ default: m.SetStatusDialog })));
const LazyOpenOnPhoneDialog = lazy(() => import("./OpenOnPhone").then((m) => ({ default: m.OpenOnPhoneDialog })));
const LazyAddPasswordDialog = lazy(() => import("./AddPassword").then((m) => ({ default: m.AddPasswordDialog })));
const LazyDeleteAccountDialog = lazy(() => import("./DeleteAccount").then((m) => ({ default: m.DeleteAccountDialog })));

/** Keeps a lazy-loaded dialog mounted once opened so closing restores focus cleanly. */
function useEverOpened(open: boolean): boolean {
  const [ever, setEver] = useState(open);
  useEffect(() => {
    if (open) setEver(true);
  }, [open]);
  return ever || open;
}

/** The account's actions the full-screen menu's "Você" card runs (TALOS's head). */
export interface AccountActions {
  status: () => void;
  profile: () => void;
  photo: () => void;
  account: () => void;
  signOut: () => void;
  who: { presence: MemberPresence | null; presenceWord?: string; handle?: string; line: string | null };
}

/**
 * The person's menu. On top (`personal`, or `head` in a team's workspace, TALOS's sidebar): their face, name and a
 * line under it (`sub`: the workspace and its counts), opening the workspaces to switch and the account's actions.
 */
export function AccountMenu({
  personal = false,
  head = false,
  face = false,
  sub,
  onWorkspace,
  actions,
  rail,
}: {
  personal?: boolean;
  head?: boolean;
  /** At the rail's foot: what left the rail for this menu (the owner, 24 November 2026), Go to… and Uso by its name. */
  rail?: { jump: () => void; usage: string };
  /** The face alone, at the foot of the page rail (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): the
   * menu opens beside it, to the left. */
  face?: boolean;
  /** Opens the workspace's full-screen menu, which holds the account's actions too ("Você"): from the head, and as an
   * item of the menu at the rail's foot. */
  onWorkspace?: () => void;
  /** In the head: what the full-screen menu's "Você" card does, handed to it (the dialogs stay mounted here). */
  actions?: { current: AccountActions | null };
  /** Under the name in the head: the workspace, then its counts (each kept whole, one under the other if need be). */
  sub?: (string | null)[];
}) {
  const onTop = personal || head;
  const { t, i18n } = useTranslation();
  const { org, me: signedIn } = useOrg();
  const me = useMe().data ?? signedIn;
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const compact = useMediaQuery(COMPACT_QUERY);
  const saveStatus = useSaveStatus();
  const [profile, setProfile] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [phone, setPhone] = useState(false);
  const [account, setAccount] = useOpenParam("account");
  const [statusOpen, setStatusOpen] = useState(false);
  const showProfile = useEverOpened(profile);
  const showPhoto = useEverOpened(photo);
  const showStatus = useEverOpened(statusOpen);
  const showPhone = useEverOpened(phone);
  const showEmail = useEverOpened(account === "email");
  const showPassword = useEverOpened(account === "password");
  const showDelete = useEverOpened(account === "delete");
  // The app's "Show QR code" for this server (Preferences › Servers).
  useEffect(() => {
    if (takePhoneAsk()) setPhone(true);
    return onPhoneAsk(() => {
      takePhoneAsk();
      setPhone(true);
    });
  }, []);
  // Forgot password › Continue on this Mac (ADR 0158): signed in now, the new password it came for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the account menu mounts
  useEffect(() => {
    if (sessionStore.get(STORAGE_KEYS.newPasswordAsk) !== "1") return;
    sessionStore.remove(STORAGE_KEYS.newPasswordAsk);
    setAccount("password");
  }, []);
  const handle = dir.memberById.get(me.user.id)?.handle;
  // Where the operator lets people reach them (`SUPPORT_EMAIL`, `SUPPORT_WHATSAPP`): the account menu's Support entry.
  const support = supportContactOf(useAuthConfig().data, me);
  // The page the person is on: what Support's draft names as where they came from.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // How you appear to yourself, read as the members column reads it (hidden stays hidden), and your line.
  const shown = usePersonPresence(me.user.id);
  const picked = shown?.person.availability;
  const presence = shown?.presence ?? null;
  const presenceWord = presence ? t(`presence.${presence}`) : undefined;
  const availability = picked ?? availabilityOf(shown?.presence);
  const line = shown?.status ? personLine(shown.status) : null;
  // Under your name: your line, or how you appear (Online, Ocupado, Ausente, Oculto) when you wrote none (ADR 0084).
  const who = [me.user.name, line?.text ?? presenceWord].filter(Boolean).join(" · ");
  const under = Boolean(line || presenceWord);

  const { signOut } = useSignOut();
  const openSettings = (section?: SettingsSection) =>
    void (section
      ? navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
      : navigate({ to: "/org/$orgId/settings", params: { orgId: org.id } }));
  // Support's draft names where the person came from: the page they were on when they opened its entry.
  const openSupport = () => {
    setSupportCameFrom(pathname);
    openSettings("support");
  };
  if (actions)
    actions.current = {
      status: () => setStatusOpen(true),
      profile: () => setProfile(true),
      photo: () => setPhoto(true),
      account: () => openSettings("account"),
      signOut: () => void signOut(),
      who: { presence, presenceWord, handle, line: line?.text ?? null },
    };
  // A dialog opens once the menu is gone and focus is back on this row, so closing the dialog lands here too.
  const afterMenu = useRef<(() => void) | null>(null);
  const openAfter = (open: () => void) => () => {
    afterMenu.current = open;
  };
  // How you appear, then what you're up to: the dialog, with your line in it when you wrote one (it shows on top).
  const statusChoices = (
    <>
      <MenuRadioGroup
        label={t("presence.appearAs")}
        value={availability}
        onValueChange={(v) => v !== availability && saveStatus({ availability: v as Availability })}
        options={AVAILABILITIES.map((a) => ({
          value: a,
          label: t(`presence.${presenceOfAvailability(a)}`),
          leading: <PresenceBadge presence={presenceOfAvailability(a)} size="lg" ring={false} />,
        }))}
      />
      <MenuSeparator />
      <MenuItem icon="message" onSelect={openAfter(() => setStatusOpen(true))}>
        {t("presence.placeholder")}
      </MenuItem>
    </>
  );

  const dialogs = (
    <Suspense fallback={null}>
      {showProfile && <LazyProfileDialog focus={profile ? "name" : null} onClose={() => setProfile(false)} />}
      {showPhoto && <LazyChangeAvatarDialog open={photo} onClose={() => setPhoto(false)} />}
      {showStatus && <LazySetStatusDialog open={statusOpen} onClose={() => setStatusOpen(false)} />}
      {showPhone && <LazyOpenOnPhoneDialog open={phone} onClose={() => setPhone(false)} />}
      {showEmail && <LazyEmailDialog open={account === "email"} onClose={() => setAccount(null)} />}
      {showPassword && <LazyAddPasswordDialog open={account === "password"} onClose={() => setAccount(null)} />}
      {showDelete && <LazyDeleteAccountDialog open={account === "delete"} onClose={() => setAccount(null)} />}
    </Suspense>
  );

  if (head)
    return (
      <>
        <button
          type="button"
          className="sidebar__org-button sidebar__org-button--me"
          aria-haspopup="dialog"
          aria-label={`${t("shell.account")}: ${who}`}
          title={who}
          onClick={onWorkspace}
        >
          <MyFace size="sm" presence={presence} presenceLabel={presenceWord} />
          <span className="sidebar__org-text">
            {/* The chevron follows the name, so the line under it keeps the row's width. */}
            {/* The face and the name alone, as the mock's foot (docs/adr/doug-0055-redesign-vidro.md). */}
            <span className="sidebar__org-name">{me.user.name}</span>
            {sub && (
              <span className="sidebar__org-meta">
                {/* The "·" before each part is drawn by the sheet: one that lands at a line's start is clipped. */}
                {sub.filter(Boolean).map((part) => (
                  <span key={part}>{part}</span>
                ))}
              </span>
            )}
          </span>
        </button>
        {dialogs}
      </>
    );

  return (
    <>
      <Menu
        side={face ? "left" : onTop ? "bottom" : "top"}
        align={face ? "end" : undefined}
        className="profile-menu"
        onClosed={() => {
          afterMenu.current?.();
          afterMenu.current = null;
        }}
        trigger={
          face ? (
            <button
              type="button"
              className="lab-rail__button lab-rail__me"
              aria-label={`${t("shell.account")}: ${who}`}
              title={who}
            >
              <MyFace size="sm" presence={presence} presenceLabel={presenceWord} />
              <span className="workspace-label">{who}</span>
            </button>
          ) : onTop ? (
            // On top, as the workspace's header is in a team's: the face (how you appear on it) and the name.
            <button
              type="button"
              className="sidebar__org-button sidebar__org-button--me"
              aria-label={`${t("shell.account")}: ${who}`}
              title={who}
            >
              <MyFace size="sm" presence={presence} presenceLabel={presenceWord} />
              <span className="sidebar__org-text">
                {/* In the head the chevron follows the name, so the line under it keeps the row's width. */}
                <span className="sidebar__org-name">
                  {me.user.name}
                  {head && <Icon name="chevronDown" size={16} />}
                </span>
                {head && sub && (
                  <span className="sidebar__org-meta">
                    {/* The "·" before each part is drawn by the sheet: one that lands at a line's start is clipped. */}
                    {sub.filter(Boolean).map((part) => (
                      <span key={part}>{part}</span>
                    ))}
                  </span>
                )}
              </span>
              {!head && <Icon name="chevronDown" size={16} />}
            </button>
          ) : (
            <button
              type="button"
              // The face stands beside the lines under it (your status line): the name's capitals at its top. A name
              // alone (while how you appear loads) centres on it.
              className={cx("sidebar__user", under && "ac-faceline")}
              aria-label={`${t("shell.account")}: ${who}`}
              title={who}
            >
              <MyFace size="sm" presence={presence} presenceLabel={presenceWord} />
              <span className="sidebar__user-text">
                <span className={cx("sidebar__user-name", under && "ac-captop")}>{me.user.name}</span>
                {line ? (
                  <StatusLine emoji={line.emoji} text={line.text} className="sidebar__user-line" />
                ) : (
                  presenceWord && <StatusLine text={presenceWord} className="sidebar__user-line" />
                )}
              </span>
            </button>
          )
        }
      >
        <div className="profile-card__head profile-menu__head">
          <MenuFace label={t("photo.change")} onSelect={openAfter(() => setPhoto(true))}>
            <MyFace size="lg" presence={presence} presenceLabel={presenceWord} />
          </MenuFace>
          <span className="list-col">
            <span className="profile-card__name ac-captop">{me.user.name}</span>
            <span className="small muted">{[handle && `@${handle}`, presenceWord].filter(Boolean).join(" · ")}</span>
          </span>
        </div>
        {line && shown?.status && (
          <div className="profile-card__status profile-menu__line">
            <span className="profile-card__status-emoji" aria-hidden="true">
              {line.emoji}
            </span>
            <span>
              {line.text}
              <small>{statusEndNote(t, i18n.language, shown.status.until, true)}</small>
            </span>
          </div>
        )}
        {/* At the rail's foot the plans are rings over the face (`RailUsage`): the menu carries none. */}
        {!face && <PlanNearLimitItem />}
        <MenuSeparator />
        {rail && (
          <>
            <MenuItem icon="search" onSelect={rail.jump}>
              {t("palette.jump")}
            </MenuItem>
            <MenuItem icon="chart" onSelect={() => openSettings("usage")}>
              {rail.usage}
            </MenuItem>
            <MenuItem icon="settings" onSelect={() => openSettings()}>
              {t("shell.settings")}
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        {/* A phone has no room beside the menu for another one: there the choices are in it. */}
        {compact ? (
          <>
            {statusChoices}
            <MenuSeparator />
          </>
        ) : (
          <MenuSub icon="smile" label={t("presence.setStatus")}>
            {statusChoices}
          </MenuSub>
        )}
        <MenuItem icon="edit" onSelect={openAfter(() => setProfile(true))}>
          {t("shell.editProfile")}
        </MenuItem>
        {personal && (
          <MenuItem icon="person" onSelect={() => openSettings("account")}>
            {t("settings.section.account")}
          </MenuItem>
        )}
        {/* Where the operator lets people reach them (`SUPPORT_EMAIL`, `SUPPORT_WHATSAPP`): nowhere otherwise. */}
        {support ? (
          <MenuItem icon="question" onSelect={openSupport}>
            {t("settings.section.support")}
          </MenuItem>
        ) : null}
        {/* In a personal workspace: every section, what a team's workspace menu opens. In a team's: Your account (the
            rail's menu has the workspace's settings above). */}
        {rail ? (
          <MenuItem icon="person" onSelect={() => openSettings("account")}>
            {t("settings.section.account")}
          </MenuItem>
        ) : (
          <MenuItem icon="settings" onSelect={() => openSettings(personal ? undefined : "account")}>
            {t("shell.settings")}
          </MenuItem>
        )}
        {import.meta.env.DEV && (
          <MenuItem icon="grid" onSelect={() => void navigate({ to: "/dev/gallery" })}>
            {t("shell.gallery")}
          </MenuItem>
        )}
        {onTop && (
          <>
            <MenuSeparator />
            {onWorkspace && (
              <MenuItem icon="settings" onSelect={openAfter(onWorkspace)}>
                {t("shell.workspaceMenuOf", { name: org.name })}
              </MenuItem>
            )}
            <MenuWorkspaces />
          </>
        )}
        {/* At the rail's foot: the workspace's own menu (its workspaces, members and settings), as no mark opens it there. */}
        {!onTop && onWorkspace && (
          <>
            <MenuSeparator />
            <MenuItem icon="grid" onSelect={openAfter(onWorkspace)}>
              {t("shell.workspaceMenuOf", { name: org.name })}
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        <MenuItem icon="arrowRight" danger onSelect={() => void signOut()}>
          {t("auth.signOut")}
        </MenuItem>
      </Menu>
      {dialogs}
    </>
  );
}

/**
 * Your workspaces in the account menu of a personal workspace (ADR 0159): the workspace menu's list, then New
 * workspace when the person may make one. In the desktop app (ADR 0154) by server, then Add workspace; New workspace
 * (it makes one here) sits under this server's workspaces only on a server of one's own, since on TALOS Add
 * workspace makes one (`offersNewWorkspace`). Mounted only while the menu is open: the counts load then. No role beside
 * each: one person's own workspaces.
 */
export function MenuWorkspaces() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const look = useWorkspaceLook();
  const notes = workspaceNotes(t, i18n.language, me.organizations);
  const groups = useWorkspaceGroups({ orgs: me.organizations, currentOrgId: org.id });
  const api = useApi();
  const navigate = useNavigate();
  const go = (orgId: string) => void navigate({ to: "/org/$orgId", params: { orgId } });
  const newWorkspace = offersNewWorkspace(me.user.canCreateWorkspace, groups) && (
    <MenuItem icon="plus" onSelect={() => void navigate({ to: "/onboarding" })}>
      {t("shell.newWorkspace")}
    </MenuItem>
  );
  const addAccount = (
    <MenuItem
      icon="plus"
      description={t("shell.addAccountHint")}
      onSelect={() => void navigate({ to: "/login", search: { add: true } })}
    >
      {t("shell.addAccount")}
    </MenuItem>
  );
  if (groups)
    return (
      <>
        <MenuHeading>{t("shell.yourWorkspaces")}</MenuHeading>
        {groups.map((g) => (
          <Fragment key={groupKey(g)}>
            {groups.length > 1 && <MenuHeading>{groupTitle(t, g)}</MenuHeading>}
            {accountAlone(g) && (
              <MenuItem
                leading={<Avatar kind="person" name={g.account.name} size="sm" />}
                onSelect={() => {
                  void announceSwitch(g.account.name, null, t);
                  void switchAccount(api, g.account.userId).catch(() => {});
                }}
              >
                {g.account.name}
              </MenuItem>
            )}
            {g.rows.map((o) => {
              const shown = g.here ? look(o, "sm", 20) : look({ ...o, id: "" }, "sm", 20);
              return (
                <MenuItem
                  key={o.id}
                  leading={shown.leading}
                  description={[shown.sub, g.here ? notes.get(o.id) : null].filter(Boolean).join(" · ") || undefined}
                  current={o.current}
                  hint={!o.current && o.unread > 0 ? <CountChip>{o.unread}</CountChip> : undefined}
                  onSelect={() => {
                    if (g.here) {
                      if (!o.current) go(o.id);
                    } else openElsewhere(api, g, o.id, o.name, t);
                  }}
                >
                  {shown.name}
                </MenuItem>
              );
            })}
            {g.here && newWorkspace}
          </Fragment>
        ))}
        {/* What adds one, apart from the list it adds to. */}
        <MenuSeparator />
        {groups.some((g) => g.desktop) && (
          <MenuItem
            icon="plus"
            description={t("shell.addWorkspaceHint")}
            onSelect={() => void thisMac.addWorkspace().catch(() => {})}
          >
            {t("shell.addWorkspace")}
          </MenuItem>
        )}
        {addAccount}
      </>
    );
  return (
    <>
      <MenuHeading>{t("shell.yourWorkspaces")}</MenuHeading>
      {me.organizations.map((o) => {
        const shown = look(o, "sm", 20);
        return (
          <MenuItem
            key={o.id}
            leading={shown.leading}
            description={[shown.sub, notes.get(o.id)].filter(Boolean).join(" · ") || undefined}
            current={o.id === org.id}
            onSelect={() => o.id !== org.id && go(o.id)}
          >
            {shown.name}
          </MenuItem>
        );
      })}
      <MenuSeparator />
      {newWorkspace}
      {addAccount}
    </>
  );
}

/** A group's key in "Your workspaces": a server has one group per account (ADR 0183). */
export const groupKey = (g: WorkspaceGroup) => `${g.server} ${g.account?.userId ?? ""}`;

/**
 * A group's line in "Your workspaces" as words: its server in the desktop app (ADR 0154), and whose account it is
 * where a server has several (ADR 0183); outside the app there is one server, so the account alone.
 */
export function groupTitle(t: TFunction, g: WorkspaceGroup): string {
  if (!g.desktop) return g.account?.email ?? g.name;
  const server = g.cloud ? g.name : `${g.name} · ${t("shell.yourServer")}`;
  return g.several && g.account ? `${server} · ${g.account.email}` : server;
}

/** Another account of this browser with no workspace yet: its own row is the way to it. */
export const accountAlone = (
  g: WorkspaceGroup,
): g is WorkspaceGroup & { account: NonNullable<WorkspaceGroup["account"]> } =>
  g.sameServer && !g.here && g.account !== null && g.rows.length === 0;

/**
 * In the account menu, the one of your plans near or at its limit (from `PLAN_ALMOST`, 80%: "Quase no limite"), at
 * its limit first: its maker's mark, its name and its state, opening Configurações › Uso. Nothing otherwise. Your
 * accounts are read, and their usage looked up again (it comes back as `machine.updated`), when the menu opens.
 */
function PlanNearLimitItem() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const plan = planNearLimit(ownPlanLines(t, useAiAccounts(org.id).data, dir.agents, me.user.id));
  useEffect(() => {
    void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [api, org.id]);
  if (!plan) return null;
  return (
    <MenuItem
      leading={
        <Suspense fallback={null}>
          <LazyProviderLogo id={plan.logo} size="xs" />
        </Suspense>
      }
      hint={planWord(t, i18n.language, plan.usage)}
      onSelect={() =>
        void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section: "usage" } })
      }
    >
      <span className="profile-menu__plan">{plan.name}</span>
    </MenuItem>
  );
}
