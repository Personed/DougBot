import {
  routinesQuery,
  useBrand,
  useConnections,
  useCredentials,
  useInstinctMode,
  useMachines,
  useNoticePrefs,
  useSetChatPrefs,
  useSetInstinctMode,
  useSettings,
  useSkills,
} from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { DEV_ROWS, devModeOn } from "@talos/client/lib/simple-mode";
import { Dialog, DialogBody, Icon, type IconName, Menu, MenuRadioGroup, Switch } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { type ThemePreference, useTheme } from "@/lib/theme";
import { useToast } from "@/lib/toast";
import { useOrg } from "../org-context";

/*
 * The settings' two lists (docs/adr/doug-0055-redesign-vidro.md): Geral, the mock's six rows (the company, its text,
 * the brand; Modo Instinto; my approvals, the theme, my notices) with Modo Dev at the end, and with Modo Dev on the technical rows
 * under its switch, each with its count. Modo Dev is doug-0045's choice ("Mostrar opções avançadas",
 * `chatPrefs.advanced`), renamed and moved here: each person's own, per workspace. What Geral held before moved where
 * it belongs (`SIMPLE_SETTINGS_PARTS`): GIFs with the team, the voice with the AI, the portal with the connected apps,
 * "Ao abrir o app" with the account.
 */

type Row = {
  id: string;
  title: string;
  sub?: ReactNode;
  /** The word or count on the right, before the chevron (the mock's "Mudar ›", "3 ›"). */
  value?: ReactNode;
  icon?: IconName;
  section?: string;
  to?: string;
  search?: Record<string, string>;
  control?: ReactNode;
  /** The row is a button: a dialog of its own. */
  onClick?: () => void;
  /** The row opens a small menu of choices (the theme). */
  menu?: (row: ReactNode) => ReactNode;
};

function rowInner(r: Row) {
  return (
    <>
      {r.icon && (
        <span className="vd-menu__icon">
          <Icon name={r.icon} size={18} />
        </span>
      )}
      <span className="vd-menu__text">
        <span className="vd-menu__title">{r.title}</span>
        {r.sub && <small className="vd-menu__sub">{r.sub}</small>}
      </span>
      {r.control ??
        (r.value !== undefined && r.value !== null ? (
          <span className="vd-menu__value">
            {r.value}
            <Icon name="chevronRight" size={16} />
          </span>
        ) : (
          <Icon name="chevronRight" size={16} className="vd-menu__chev" />
        ))}
    </>
  );
}

function MenuCard({ rows }: { rows: Row[] }) {
  const { org } = useOrg();
  if (rows.length === 0) return null;
  return (
    <div className="vd-menu vd-card">
      {rows.map((r) => {
        const inner = rowInner(r);
        if (r.control) {
          return (
            <div key={r.id} className="vd-menu__row" data-row={r.id}>
              {inner}
            </div>
          );
        }
        if (r.menu || r.onClick) {
          const button = (
            <button key={r.id} type="button" className="vd-menu__row" data-row={r.id} onClick={r.onClick}>
              {inner}
            </button>
          );
          return r.menu ? <Fragment key={r.id}>{r.menu(button)}</Fragment> : button;
        }
        return r.to ? (
          <Link
            key={r.id}
            to={`/org/$orgId${r.to}` as "/org/$orgId/routines"}
            params={{ orgId: org.id }}
            className="vd-menu__row"
            data-row={r.id}
          >
            {inner}
          </Link>
        ) : (
          <Link
            key={r.id}
            to="/org/$orgId/settings/$section"
            params={{ orgId: org.id, section: r.section ?? r.id }}
            search={r.search}
            className="vd-menu__row"
            data-row={r.id}
          >
            {inner}
          </Link>
        );
      })}
    </div>
  );
}

/** The Modo Dev switch: on, Desenvolvedor shows; theirs, per workspace, every device. */
export function DevModeSwitch() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const prefs = useSetChatPrefs(org.id);
  const toast = useToast();
  if (org.chatPrefs === undefined) return null;
  return (
    <Switch
      checked={devModeOn(org)}
      onCheckedChange={(on) =>
        prefs.mutate({ advanced: on }, { onError: () => toast.show(t("simpleMode.toggle.failed")) })
      }
      aria-label={t("places.settings.devMode")}
    />
  );
}

/**
 * Modo Instinto (docs/adr/doug-0080-instinct-mode.md) on Geral's own list, so whether it is on shows at a glance:
 * read by who configures the workspace, switched by owners and administrators. Its purchase limit stays on the
 * company's page (`InstinctModeCard`, under Empresa).
 */
function InstinctRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const view = useInstinctMode(org.id, can(org, "configure")).data;
  const set = useSetInstinctMode(org.id);
  const toast = useToast();
  if (!view) return null;
  return (
    <MenuCard
      rows={[
        {
          id: "instinct",
          title: t("instinct.title"),
          sub: view.canEdit ? (
            <>
              {t("ux.instinctAction")}. {t("ux.instinctScope")} {t("ux.instinctExamples")}
            </>
          ) : (
            t("instinct.adminsOnly")
          ),
          control: (
            <Switch
              checked={view.on}
              onCheckedChange={(on) => set.mutate({ on }, { onError: () => toast.show(t("instinct.failed"), "error") })}
              disabled={!view.canEdit || set.isPending}
              aria-label={t("instinct.title")}
            />
          ),
        },
      ]}
    />
  );
}

/** Modo Dev as its own card: what it shows while off, that it is mine while on. */
function DevModeCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  if (org.chatPrefs === undefined) return null;
  return (
    <MenuCard
      rows={[
        {
          id: "dev",
          title: t("places.settings.devMode"),
          sub: devModeOn(org) ? t("places.settings.devModeOn") : t("places.settings.devModeOff"),
          control: <DevModeSwitch />,
        },
      ]}
    />
  );
}

/** The brand the Doug team keeps (docs/adr/doug-0030-time-doug.md, `doug-team/brand.ts`), read here; its guide opens. */
function BrandDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const brand = useBrand(org.id, i18n.language, open);
  const view = brand.data?.brand ?? null;
  const tone = view
    ? [
        ...view.tones.map((id) => brand.data?.tones.find((w) => w.id === id)?.label ?? id),
        ...(view.tone ? [view.tone] : []),
      ].join(", ")
    : "";
  const lines: [string, string][] = view
    ? (
        [
          [t("places.settings.brandTone"), tone],
          [t("places.settings.brandSite"), view.site ?? ""],
          ["Instagram", view.instagram ?? ""],
          [t("places.settings.brandAudience"), view.audience ?? ""],
          [t("places.settings.brandFiles"), view.files.map((f) => f.title).join(", ")],
        ] as [string, string][]
      ).filter(([, v]) => v.trim())
    : [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={view?.company || t("places.settings.brand")}
      description={t("places.settings.brandSub")}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody>
        {brand.isPending ? null : !view ? (
          <p className="vd-brand__empty">{t("places.settings.brandEmpty")}</p>
        ) : (
          <>
            <dl className="vd-brand">
              {lines.map(([k, v]) => (
                <div key={k} className="vd-brand__line">
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            {brand.data?.skillId && (
              <Link
                to="/org/$orgId/settings/$section"
                params={{ orgId: org.id, section: "skills" }}
                search={{ skill: brand.data.skillId }}
                className="ac-btn ac-btn--secondary ac-btn--sm vd-brand__open"
                onClick={() => onOpenChange(false)}
              >
                {t("places.settings.brandOpen")}
              </Link>
            )}
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}

/** The mock's six rows: the company's three (who configures), then my approvals, the theme and my notifications. */
function GeneralRows() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const theme = useTheme();
  const configures = can(org, "configure");
  const settings = useSettings(org.id);
  const notices = useNoticePrefs(org.id);
  const [brandOpen, setBrandOpen] = useState(false);
  const level = settings.data ? (settings.data.approvalsLevel ?? "risky") : null;
  const noticesOn = notices.data ? notices.data.categories.some((c) => c.on) : null;
  return (
    <>
      {configures && (
        <MenuCard
          rows={[
            {
              id: "company",
              section: "general",
              title: t("places.settings.company"),
              sub: t("places.settings.companySub", { name: org.name }),
              value: t("places.settings.valueChange"),
            },
            {
              id: "about",
              section: "general",
              title: t("places.settings.about"),
              sub: t("places.settings.aboutSub"),
              value: t("places.settings.valueEdit"),
            },
            {
              id: "brand",
              title: t("places.settings.brand"),
              sub: t("places.settings.brandSub"),
              value: t("places.settings.valueSee"),
              onClick: () => setBrandOpen(true),
            },
          ]}
        />
      )}
      <InstinctRow />
      <MenuCard
        rows={[
          {
            id: "approvals",
            section: "approvals",
            title: t("places.settings.approvals"),
            sub: t("places.settings.approvalsSub"),
            value: level ? t(`places.settings.approvalsLevel.${level}`) : undefined,
          },
          {
            id: "theme",
            title: t("shell.theme"),
            sub: t(`places.settings.themeSub.${theme.preference}`),
            value: t(`places.settings.theme.${theme.preference}`),
            // A small choice, as the mock's "Automático ›" opens: not a segmented control on the row.
            menu: (row) => (
              <Menu trigger={row} align="end" label={t("shell.theme")}>
                <MenuRadioGroup
                  label={t("shell.theme")}
                  value={theme.preference}
                  onValueChange={(v) => theme.setPreference(v as ThemePreference)}
                  options={(["system", "light", "dark"] as const).map((v) => ({
                    value: v,
                    label: t(`places.settings.theme.${v}`),
                  }))}
                />
              </Menu>
            ),
          },
          {
            id: "notifications",
            section: "notifications",
            title: t("places.settings.notifications"),
            sub: t("places.settings.notificationsSub"),
            value:
              noticesOn === null
                ? undefined
                : noticesOn
                  ? t("places.settings.notificationsOn")
                  : t("places.settings.notificationsOff"),
          },
        ]}
      />
      {configures && <BrandDialog open={brandOpen} onOpenChange={setBrandOpen} />}
    </>
  );
}

/**
 * The technical rows as the mock's dev view: two groups, each row with its count from the data (the MCP servers, the
 * keys, the routines a webhook or an event starts, the computers, the skills), then the rest of Desenvolvedor.
 */
function DevRows() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const connections = useConnections(org.id);
  const credentials = useCredentials(org.id, can(org, "configure"));
  const routines = useQuery({ ...routinesQuery(api, org.id), retry: false });
  const machines = useMachines(org.id);
  const skills = useSkills(org.id);
  const live = (connections.data ?? []).filter((c) => !c.revokedAt);
  const names = [...new Set(live.map((c) => c.label || c.connector))];
  const shownNames = names.length > 3 ? `${names.slice(0, 3).join(", ")}…` : names.join(", ");
  const byEvent = routines.data?.filter((r) => r.trigger.type === "webhook" || r.trigger.type === "event");
  const online = (machines.data ?? []).filter((m) => m.online).length;
  const count = (n: number | undefined) => (n === undefined ? undefined : String(n));
  const rows: Record<string, Partial<Row>> = {
    mcp: {
      value: count(connections.data ? live.length : undefined),
      ...(live.length > 0 ? { sub: t("places.dev.mcpCount", { count: live.length, names: shownNames }) } : {}),
    },
    keys: { value: count(credentials.data?.length) },
    webhooks: { value: count(byEvent?.length), sub: <span className="vd-mono">{t("places.dev.webhooksSub")}</span> },
    computers: {
      value: count(machines.data?.length),
      ...(machines.data?.length ? { sub: t("places.dev.computersOnline", { count: online }) } : {}),
    },
    cliMcps: { value: t("places.dev.valueOpen") },
    tools: { value: t("places.dev.valueOpen") },
    history: { value: t("places.dev.valueOpen") },
    skills: { value: count(skills.data?.length) },
  };
  const all: Row[] = DEV_ROWS.map((r) => ({
    id: r.id,
    title: t(`places.dev.${r.id}`),
    sub: t(`places.dev.${r.id}Sub`),
    ...("to" in r ? { to: r.to } : { section: r.section }),
    ...rows[r.id],
  }));
  return (
    <>
      <MenuCard rows={all.slice(0, 5)} />
      <MenuCard rows={all.slice(5)} />
    </>
  );
}

/**
 * With Modo Dev on, Geral's own rows after the technical groups, folded under one "Geral" row that opens them in
 * place (the mock's dev view ends with the groups; every row stays reachable).
 */
function GeneralFold() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <div className="vd-menu vd-card">
        <button
          type="button"
          className="vd-menu__row vd-fold"
          data-row="general-fold"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="vd-menu__text">
            <span className="vd-menu__title">{t("settings.section.start")}</span>
            <small className="vd-menu__sub">{t("settings.sectionText.start")}</small>
          </span>
          <Icon name="chevronDown" size={16} className="vd-menu__chev vd-fold__chev" />
        </button>
      </div>
      <div id={id} hidden={!open}>
        {open && <GeneralRows />}
      </div>
    </>
  );
}

/**
 * Geral: the mock's six rows and Modo Dev; with Modo Dev on, the mock's dev view: the switch, then Desenvolvedor's
 * groups, then Geral's own rows folded under one row (`GeneralFold`).
 */
export function StartSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dev = devModeOn(org);
  return (
    <div className="vd-settings">
      <header className="vd-settings__head">
        <h2>{t("settings.section.start")}</h2>
        <p>{dev ? t("places.settings.devOnLead") : t("settings.sectionText.start")}</p>
      </header>
      {dev ? (
        <>
          <DevModeCard />
          <h3 className="vd-settings__group">{t("settings.section.developer")}</h3>
          <DevRows />
          <GeneralFold />
        </>
      ) : (
        <>
          <GeneralRows />
          <DevModeCard />
        </>
      )}
    </div>
  );
}

/** Desenvolvedor: the same switch and the technical groups, as Geral shows them with Modo Dev on. */
export function DeveloperSection() {
  const { t } = useTranslation();
  return (
    <div className="vd-settings">
      <header className="vd-settings__head">
        <h2>
          {t("settings.section.developer")} <span className="vd-devtag">{t("places.settings.devTag")}</span>
        </h2>
        <p>{t("settings.sectionText.developer")}</p>
      </header>
      <DevModeCard />
      <DevRows />
    </div>
  );
}
