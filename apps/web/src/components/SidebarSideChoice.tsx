import { Segmented } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { type SidebarSide, useNavigationSide } from "@/lib/navigation-side";

export function SidebarSideChoice({ paired = false }: { paired?: boolean }) {
  const { t } = useTranslation();
  const { right, choose } = useNavigationSide();
  const label = t(paired ? "shell.sidebarSetup.conversationSide" : "shell.sidebarSetup.side");
  return (
    <div className="sidebar-position">
      <span className="sidebar-setup__heading">{label}</span>
      <Segmented<SidebarSide>
        label={label}
        size="sm"
        value={right ? "right" : "left"}
        onValueChange={choose}
        options={[
          { value: "left", label: t("shell.sidebarSetup.left") },
          { value: "right", label: t("shell.sidebarSetup.right") },
        ]}
      />
      {paired && (
        <small className="muted">
          {t(right ? "shell.sidebarSetup.shortcutsLeft" : "shell.sidebarSetup.shortcutsRight")}
        </small>
      )}
    </div>
  );
}
