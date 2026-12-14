import type { AgentSection, AgentTab, BrainScreen } from "@talos/client/lib/agent-edit";
import { agentGrammar } from "@talos/client/lib/grammar";
import { Button } from "@talos/ui";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";

const LazyAgentPage = lazy(() => import("@/pages/AgentPage").then((m) => ({ default: m.AgentPage })));

/**
 * The agent's page in the side panel (`SidePanel`), wider than a thread. Its ×, the scrim, Esc (`useEscClose`) and its
 * opener again (`closeRequest`, a new number each time) close it, asking first when something is unsaved. Its tab is
 * the URL's (`useAgentPanel`): a tab picked inside goes to `onTab`.
 */
export function AgentPanel({
  agentId,
  tab,
  item,
  closeRequest: asked,
  onTab,
  onClose,
}: {
  agentId: string;
  tab?: AgentTab;
  /** The memory or skill to land on in Memória; with `tab` "settings", `brain:<screen>` for "Quem pensa". */
  item?: string;
  closeRequest?: number;
  /** No tab: the agent's page as it opens (docs/adr/doug-0017-agents-lean.md). */
  onTab: (tab: AgentTab | undefined) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const name = dir.agentById.get(agentId)?.name ?? "";
  const [closeRequest, setCloseRequest] = useState(0);
  const request = () => setCloseRequest((n) => n + 1);
  useEscClose(request);
  useEffect(() => {
    if (asked) setCloseRequest((n) => n + 1);
  }, [asked]);
  return (
    <SidePanel
      inAddress
      dock
      className="thread-panel--wide"
      label={t("agentPage.panel.label", agentGrammar(name))}
      onClose={request}
    >
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="close"
        className="thread-panel__close"
        aria-label={t("common.close")}
        title={t("common.close")}
        onClick={request}
      />
      {/* Scrolled, a band of the panel's own ground holds the × so nothing passes under it (threads.css). */}
      <div
        className="thread-panel__page"
        onScroll={(e) => {
          const scrolled = e.currentTarget.scrollTop > 0;
          e.currentTarget.parentElement?.toggleAttribute("data-scrolled", scrolled);
        }}
      >
        <AgentPanelPage
          agentId={agentId}
          tab={tab}
          item={item}
          onTab={onTab}
          onClose={onClose}
          closeRequest={closeRequest}
        />
      </div>
    </SidePanel>
  );
}

/**
 * The agent's page as a panel holds it, wherever that panel is: floating or docked (`AgentPanel`), or under Ajustes in
 * the pane of its own DM (`AgentSidebar`, `embedded`). The tab is the URL's; a section and "Quem pensa"'s screen are
 * the panel's own.
 */
export function AgentPanelPage({
  agentId,
  tab,
  item,
  closeRequest,
  onTab,
  onClose,
  embedded,
}: {
  agentId: string;
  tab?: AgentTab;
  item?: string;
  /** Close, asking first when something is unsaved (a new number each time). */
  closeRequest?: number;
  onTab: (tab: AgentTab | undefined) => void;
  onClose: () => void;
  /** Under the DM pane's Ajustes: its tabs and its close are the pane's, the page needs no room for a × of its own. */
  embedded?: boolean;
}) {
  const shown = tab;
  // "brain:<screen>" (the model picker's "Mais opções"): "Quem pensa" opens on that screen.
  const [brainAt] = useState(() =>
    tab === "settings" && item?.startsWith("brain:") ? (item.slice(6) as BrainScreen) : undefined,
  );
  // A section belongs to the tab it was picked on: a tab the URL moves to (Back, a card) opens at its top.
  const [picked, setPicked] = useState<{ tab: AgentTab | undefined; section?: AgentSection }>(() =>
    brainAt ? { tab: "settings", section: "brain" } : { tab: shown },
  );
  useEffect(() => {
    if (shown === undefined) setPicked({ tab: undefined });
  }, [shown]);
  return (
    <Suspense fallback={null}>
      <LazyAgentPage
        agentId={agentId}
        tab={shown}
        section={picked.tab === shown ? picked.section : undefined}
        {...(brainAt ? { brainAt } : { item })}
        onNavigate={(next, section) => {
          if (next === shown) {
            setPicked({ tab: next, section });
          } else {
            if (next !== undefined) setPicked({ tab: next, section });
            onTab(next);
          }
        }}
        onClose={onClose}
        closeRequest={closeRequest}
        {...(embedded ? { embedded } : {})}
      />
    </Suspense>
  );
}
