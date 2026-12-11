import type { Channel } from "@talos/client";
import { shownName } from "@talos/client/lib/shown-name";
import { Avatar, Icon } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "./AgentAvatar";
import { askSidebarRoom, onSidebarChange, sidebarHandToggles } from "./shell-events";

export { askSidebarRoom, onSidebarChange, sidebarHandToggles };

/** In place of an agent's or a person's row that failed to draw (`ErrorBoundary`): the rest of the sidebar works. */
export function UnshownRow() {
  const { t } = useTranslation();
  return (
    <span className="sidebar__item sidebar__item--unshown" title={t("shell.unshown")}>
      <Icon name="alert" />
      <span className="sidebar__item-label">{t("shell.unshown")}</span>
    </span>
  );
}

export const unshownRow = () => <UnshownRow />;

/** A client's row (docs/adr/doug-0055-redesign-vidro.md): who spoke last, with the Doug's face over its corner. */
export function ClientFaces({
  last,
  rightHandId,
}: {
  last: NonNullable<Channel["lastMessage"]>;
  rightHandId: string | null;
}) {
  const name = shownName(last.authorName ?? "");
  const second = rightHandId && !(last.authorType === "agent" && last.authorId === rightHandId) ? rightHandId : null;
  return (
    <span className="sidebar__pair" aria-hidden="true">
      {last.authorType === "agent" && last.authorId ? (
        <AgentAvatar agentId={last.authorId} name={name} size="sm" />
      ) : (
        <Avatar name={name || "?"} size="sm" />
      )}
      {second && (
        <span className="sidebar__pair-second">
          <AgentAvatar agentId={second} name="" size="xs" />
        </span>
      )}
    </span>
  );
}
