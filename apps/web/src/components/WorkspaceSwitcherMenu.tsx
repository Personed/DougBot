import { badgeCount } from "@talos/client/lib/unread";
import { Icon, Popover } from "@talos/ui";
import { DougLogoImage } from "@talos/ui/boot";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { useWorkspaceGroups } from "@/hooks/useWorkspaceGroups";
import { openElsewhere, useWorkspaceLook } from "./WorkspaceSwitcher";

/** Popover menu and workspace list, loaded lazily on first click of the workspace pill. */
export function WorkspaceSwitcherMenu({
  open,
  onOpenChange,
  label,
  trigger,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  trigger: ReactNode;
}) {
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      align="start"
      className="vd-wsmenu"
      label={label}
      trigger={trigger}
    >
      {open && <WorkspaceSwitcherList onDone={() => onOpenChange(false)} />}
    </Popover>
  );
}

/** The switcher's list (mounted only while open: the other accounts' counts load then). */
function WorkspaceSwitcherList({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const look = useWorkspaceLook();
  const groups = useWorkspaceGroups({ orgs: me.organizations, currentOrgId: org.id });
  const api = useApi();
  const navigate = useNavigate();
  const rows = groups
    ? groups.flatMap((g) =>
        g.rows.map((o) => ({ group: g, id: o.id, name: o.name, logo: o.logo, current: o.current, unread: o.unread })),
      )
    : me.organizations.map((o) => ({
        group: null,
        id: o.id,
        name: o.name,
        logo: o.logo,
        current: o.id === org.id,
        unread: 0,
      }));
  return (
    <div className="vd-wsmenu__in">
      <div className="vd-wsmenu__head">
        <b>{t("places.workspaces.title")}</b>
        <span>{rows.length}</span>
      </div>
      <ul className="vd-wsmenu__list">
        {rows.map((r) => {
          const shown = look({ id: r.id, name: r.name, logo: r.logo }, "md", 32);
          // The open workspace with no logo of its own wears the pill's (the official logo), so the list opens on the
          // same mark that opened it; the others keep their letter, which tells them apart.
          const leading =
            r.current && !r.logo && !shown.personal ? (
              <DougLogoImage size={32} className="vd-wsmenu__logo" label="" />
            ) : (
              shown.leading
            );
          const who = r.group && !r.group.here ? (r.group.account?.email ?? r.group.name) : null;
          return (
            <li key={`${r.group?.server ?? ""}:${r.group?.account?.userId ?? ""}:${r.id}`}>
              <button
                type="button"
                className="vd-wsmenu__row"
                aria-current={r.current || undefined}
                onClick={() => {
                  onDone();
                  if (r.group && !r.group.here) openElsewhere(api, r.group, r.id, shown.name, t);
                  else if (!r.current) void navigate({ to: "/org/$orgId", params: { orgId: r.id } });
                }}
              >
                {leading}
                <span className="vd-wsmenu__text">
                  <b>{shown.name}</b>
                  {who && <small>{who}</small>}
                </span>
                {r.current ? (
                  <Icon name="check" size={16} className="vd-wsmenu__check" />
                ) : (
                  r.unread > 0 && <span className="vd-wsmenu__count">{badgeCount(r.unread)}</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className="vd-wsmenu__row vd-wsmenu__add"
        onClick={() => {
          onDone();
          void navigate({ to: "/login", search: { add: true } });
        }}
      >
        <span className="vd-wsmenu__plus">
          <Icon name="plus" size={16} />
        </span>
        <span className="vd-wsmenu__text">
          <b>{t("places.workspaces.add")}</b>
        </span>
      </button>
    </div>
  );
}
