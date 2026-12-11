import { useAiAccounts, useCatalog, useConnections, useCustomServers } from "@talos/client";
import { connectedItems } from "@talos/client/lib/connected";
import { can } from "@talos/client/lib/permissions";
import { shownName } from "@talos/client/lib/shown-name";
import { showsAdvanced } from "@talos/client/lib/simple-mode";
import { Button, Dialog, Icon, type IconName } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { useSignOut } from "@/hooks/useSignOut";
import { useOrg } from "./org-context";
import { MyFace } from "./ProfilePhoto";
import "./account-sheet.css";

type Row = { section: string; icon: IconName; label: string; count?: string | null };

/**
 * The phone's account sheet (docs/adr/doug-0055-redesign-vidro.md, phone.html's `conta`): the person's face from the
 * narrow top bar opens it over the page. Their name, their role and the workspace, "Trocar" for another workspace;
 * then their own settings (Sua conta, Notificações), the workspace's (Empresa, Pessoas e agentes, Apps conectados, IA e
 * plano), and Sair. Each row opens its page in Ajustes.
 */
export function AccountSheet({
  open,
  onOpenChange,
  onSwitch,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Trocar": the workspace list (the top bar's switcher). */
  onSwitch: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const navigate = useNavigate();
  const { signOut } = useSignOut();
  // The mock's counts beside the workspace's rows: who is in it, the apps connected, how much of the AI's plan is used
  // (its fullest window), each only once it is known. Read only while the sheet is open.
  const dir = useDirectory(org.id);
  // What Apps conectados lists: the catalog's connections and the servers connected by address (a preset like
  // Instagram or Canva is one of those), the same `connectedItems` its page and an agent's "Pode usar" read.
  const connections = useConnections(org.id, open).data;
  const servers = useCustomServers(org.id, open).data;
  const catalog = useCatalog().data?.connectors;
  const apps = connections && servers ? connectedItems(connections, servers, catalog ?? []).length : null;
  const accounts = useAiAccounts(org.id, open).data?.accounts;
  const people = dir.members.length + dir.agents.length;
  const fullest = Math.max(-1, ...(accounts ?? []).flatMap((a) => (a.usage?.windows ?? []).map((w) => w.usedPercent)));
  const go = (section: string) => {
    onOpenChange(false);
    void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } as never });
  };
  const mine: Row[] = [
    { section: "account", icon: "message", label: t("places.settings.entry.account") },
    { section: "notifications", icon: "bell", label: t("settings.section.notifications") },
  ];
  const workspace: Row[] = [
    ...(can(org, "configure")
      ? [{ section: "start", icon: "home" as const, label: t("places.accountSheet.company") }]
      : []),
    {
      section: "members",
      icon: "grid",
      label: t("places.settings.entry.members"),
      count: people > 0 ? String(people) : null,
    },
    {
      section: "connectors",
      icon: "link",
      label: t("places.settings.entry.connectors"),
      count: apps === null ? null : String(apps),
    },
    {
      section: "usage",
      icon: "sparkle",
      label: t("places.settings.entry.usage"),
      count: fullest >= 0 ? `${Math.round(fullest)}%` : null,
    },
    ...(showsAdvanced(org)
      ? [{ section: "developer", icon: "settings" as const, label: t("places.settings.entry.developer") }]
      : []),
  ];
  const group = (rows: Row[]) => (
    <ul className="vd-acct__group vd-card">
      {rows.map((r) => (
        <li key={r.section}>
          <button type="button" className="vd-acct__row" onClick={() => go(r.section)}>
            <span className="vd-acct__icon">
              <Icon name={r.icon} size={18} />
            </span>
            <span className="vd-acct__label">{r.label}</span>
            {r.count && <span className="vd-acct__count">{r.count}</span>}
            <Icon name="chevronRight" size={16} className="vd-acct__chev" />
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("places.accountSheet.title")}
      closeLabel={t("common.close")}
      className="vd-acct"
      bare
    >
      <span className="vd-acct__grip" aria-hidden="true" />
      <div className="vd-acct__me">
        <MyFace size="lg" />
        <span className="vd-acct__who">
          <b>{shownName(me.user.name)}</b>
          <small>{[t(`roles.${org.role}`), org.name].join(" · ")}</small>
        </span>
        <Button
          size="sm"
          className="vd-acct__switch"
          onClick={() => {
            onOpenChange(false);
            onSwitch();
          }}
        >
          {t("places.accountSheet.switch")}
        </Button>
      </div>
      {group(mine)}
      {group(workspace)}
      <button type="button" className="vd-acct__out vd-card" onClick={() => void signOut()}>
        {t("auth.signOut")}
      </button>
    </Dialog>
  );
}
