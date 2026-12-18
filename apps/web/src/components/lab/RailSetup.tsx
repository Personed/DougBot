import { useSetSidebarView, useSidebarView } from "@talos/client";
import { moveRailPage, RAIL_FIXED, railSplit, withRailPage } from "@talos/client/lib/rail-pages";
import { Button, Dialog, DialogBody, DialogFooter, Icon, type IconName, Segmented } from "@talos/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SidebarSideChoice } from "@/components/SidebarSideChoice";
import { useNavigationSide } from "@/lib/navigation-side";

/** A page the rail can hold: its id (`RAIL_PAGES`), name and icon (or a brand's mark). */
export interface RailSetupPage {
  id: string;
  label: string;
  icon: IconName;
  mark?: ReactNode;
}

type Place = "always" | "more";

/**
 * "Personalizar a barra lateral" for the rail (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-08): every page this
 * person has here, each on the bar ("Sempre") or under "…" ("Em Mais"), the bar's in their order; Início always leads.
 * Saved as `SidebarView.rail`, the person's own on every device; "Restaurar o padrão" goes back to everyone's.
 */
export function RailSetupDialog({
  orgId,
  pages,
  onClose,
}: {
  orgId: string;
  pages: readonly RailSetupPage[];
  onClose: () => void;
}) {
  const { right, choose } = useNavigationSide();
  const { t } = useTranslation();
  const view = useSidebarView(orgId);
  const setView = useSetSidebarView(orgId);
  const { bar } = railSplit(pages, view.rail);
  const barIds = bar.map((p) => p.id);
  const rows = [...bar, ...pages.filter((p) => !barIds.includes(p.id))].filter((p) => p.id !== RAIL_FIXED);
  const save = (change: (rail: string[] | null | undefined) => string[] | null) =>
    setView((now) => ({ ...now, rail: change(now.rail) }));
  const shownOnBar = barIds.filter((id) => id !== RAIL_FIXED);
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("shell.customizeSidebar")}
      closeLabel={t("common.close")}
      width={640}
    >
      <DialogBody>
        <SidebarSideChoice paired />
        <ul className="sidebar-setup" data-rail-setup>
          {rows.map((p) => {
            const on = barIds.includes(p.id);
            const at = shownOnBar.indexOf(p.id);
            // An arrow shows only where it moves something: a page under "…" has no place on the bar to change.
            const up = on && at > 0;
            const down = on && at < shownOnBar.length - 1;
            return (
              <li key={p.id} className="sidebar-setup__row" data-page={p.id}>
                <span className="settings-row__icon" aria-hidden="true">
                  {p.mark ?? <Icon name={p.icon} size={16} />}
                </span>
                <span className="sidebar-setup__name">{p.label}</span>
                <Segmented<Place>
                  block
                  size="sm"
                  label={p.label}
                  value={on ? "always" : "more"}
                  onValueChange={(place) => save((rail) => withRailPage(rail, p.id, place === "always"))}
                  options={[
                    { value: "always", label: t("shell.sidebarSetup.always") },
                    { value: "more", label: t("shell.sidebarSetup.more") },
                  ]}
                />
                <span className="sidebar-setup__moves">
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="chevronUp"
                    aria-label={`${t("contextMenu.moveUp")}: ${p.label}`}
                    disabled={!up}
                    data-idle={!up || undefined}
                    onClick={() => save((rail) => moveRailPage(rail, barIds, p.id, -1))}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="chevronDown"
                    aria-label={`${t("contextMenu.moveDown")}: ${p.label}`}
                    disabled={!down}
                    data-idle={!down || undefined}
                    onClick={() => save((rail) => moveRailPage(rail, barIds, p.id, 1))}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="ghost"
          icon="undo"
          disabled={!view.rail && !right}
          onClick={() => {
            choose("left");
            if (view.rail) save(() => null);
          }}
        >
          {t("shell.sidebarSetup.reset")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
