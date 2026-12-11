import type { Channel, PortalCard } from "@talos/client";
import {
  isPortalOff,
  useChannels,
  usePortalBoard,
  usePortalOverview,
  usePortalPlan,
  useSetPortalClientMode,
} from "@talos/client";
import { channelTitle } from "@talos/client/lib/channel-name";
import { can } from "@talos/client/lib/permissions";
import { portalClientName, portalCountWords, portalTotals } from "@talos/client/lib/portal";
import { isRightHand } from "@talos/client/lib/right-hand";
import {
  Button,
  Dialog,
  DialogBody,
  DougMark,
  EmptyState,
  Menu,
  MenuItem,
  MenuSeparator,
  PageHeader,
  Segmented,
} from "@talos/ui";
import { type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { CardDetailDialog } from "@/components/portal/CardDetailDialog";
import {
  ClientColorMenu,
  ClientMark,
  usePortalClientColors,
  usePortalClientLogos,
} from "@/components/portal/client-color";
import { HiddenClients } from "@/components/portal/client-edit";
import { NewBoardButton } from "@/components/portal/NewBoardDialog";
import { NewListDialog } from "@/components/portal/NewListDialog";
import { PlanLegend } from "@/components/portal/PlanLegend";
import { PortalBoard } from "@/components/portal/PortalBoard";
import { PortalHome } from "@/components/portal/PortalHome";
import { PortalNotices } from "@/components/portal/PortalNotices";
import { PortalPlanTab } from "@/components/portal/PortalPlanTab";
import { PortalPosted } from "@/components/portal/PortalPosted";
import { usePortalClientLinks } from "@/components/portal/portal-link";
import { SendDialog } from "@/components/portal/SendDialog";
import { usePortalSearch } from "@/components/portal/search";
import { usePortalOn } from "@/components/SidebarSetup";
import { ClientFaces } from "@/components/sidebar-helpers";
import { useDirectory } from "@/hooks/useDirectory";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { useScrollEdges } from "@/lib/scroll-edges";
import "./issues.css";
import "./portal.css";

/** What "Send for approval" starts from: a card of the board (its fields and files go along), or nothing. */
type Sending = { card: PortalCard | null };

/**
 * The approval portal (ADR 9001): with no client picked, every client at a glance (what waits on the team first);
 * with one (`?client=`), its board from To do to Scheduled, its strategic schedule (`tab=plan`: the team's lists, or
 * a calendar) and the list of what was published. A card opens in its own dialog (`card=<id>`). Any member reads it;
 * whoever may give agents work (`assign_work`) makes lists (the head's "New list" puts one first in the schedule) and
 * cards in them, moves them and sends for approval. A server with no
 * portal says so, and one that didn't answer offers another try. While the portal itself doesn't answer, the server
 * shows its last good read: the page says so, with when it was read, and how many changes still wait to reach it.
 */
export function PortalPage() {
  return usePortalOn() ? <PortalHere /> : <PortalSoon />;
}

/**
 * No client or project yet, the same page in simple mode and with every option: what to do and the button that does it,
 * or for who can't, who can.
 */
export function NoClients({ changes }: { changes: boolean }) {
  const { t } = useTranslation();
  const look = useRightHandLook();
  return (
    <EmptyState
      size="page"
      agent={look}
      title={t("portal.empty.clients")}
      actions={changes && <NewBoardButton variant="primary" />}
    >
      {t(changes ? "portal.empty.clientsText" : "portal.empty.clientsViewer")}
    </EmptyState>
  );
}

/**
 * Portal in a workspace that doesn't hold this server's approval portal (one per server, ADR 9001 §18; `portalHere`):
 * the place stays, and says what it will be. No data, no buttons, nothing that waits.
 */
export function PortalSoon() {
  const { t } = useTranslation();
  return (
    <div className="page portal-soon">
      <PageHeader title={t("portal.title")} />
      <section className="portal-soon__card vd-card" aria-labelledby="portal-soon-line">
        <DougMark size={56} className="portal-soon__mark" />
        <p className="portal-soon__line" id="portal-soon-line">
          {t("portal.soon.line")}
        </p>
        <span className="portal-soon__when">{t("portal.soon.when")}</span>
      </section>
    </div>
  );
}

function PortalHere() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { client, tab, view, card, go, openCard } = usePortalSearch();
  const changes = can(org, "assign_work");
  const overview = usePortalOverview(org.id);
  const board = usePortalBoard(org.id, client);
  const [newList, setNewList] = useState(false);
  const [legend, setLegend] = useState(false);
  const plan = usePortalPlan(org.id, legend ? client : null);
  // The client's group, as its sidebar row draws it (the mock's Cronograma header): who spoke last, the Doug over its
  // corner. Matched by name, as the conversation header finds its client; a client with a logo keeps it.
  const channels = useChannels(org.id).data;
  const dir = useDirectory(org.id);
  const rightHand = dir.agents.find((a) => isRightHand(a));
  const logo = usePortalClientLogos().get(client ?? "");
  const color = usePortalClientColors().get(client ?? "");
  const [sending, setSending] = useState<Sending | null>(null);
  const clientLinks = usePortalClientLinks();
  // The tabs' track slides sideways on a phone: its edges fade where there are more tabs (portal.css).
  const tabsRow = useRef<HTMLDivElement>(null);
  const tabsTrack = useRef<HTMLElement | null>(null);
  const tabsShown = Boolean(client && board.data);
  useLayoutEffect(() => {
    tabsTrack.current = tabsShown ? (tabsRow.current?.querySelector<HTMLElement>(".ac-seg") ?? null) : null;
  }, [tabsShown]);
  useScrollEdges(tabsTrack, [tabsShown, tab], "x");

  const shown = client ? board : overview;
  const off = isPortalOff(overview.error) || isPortalOff(board.error);
  const clients = overview.data?.clients ?? [];
  const totals = portalTotals(clients);
  const summary = clients.find((c) => c.client === client);
  // A production board (ADR 9001 §21): its lists are the work's states, with no calendar and no dates.
  const production = summary?.mode === "production";
  const setMode = useSetPortalClientMode(org.id);
  const group = client ? clientGroupOf(channels ?? [], client, summary?.name ?? null) : undefined;
  const known = clients.map((c) => c.client);
  // On a client's page the mock keeps one action, "+ Lista", where there are lists (the schedule and the materials);
  // sending, the client's colour and the stages' legend are in the tabs' "···".
  const lists = tab === "plan" || tab === "materials";
  const actions = changes && !off && (client ? board.data && lists : overview.data) && (
    <>
      {!client && <NewBoardButton compact />}
      {!client && clients.length > 0 && (
        <Button
          variant="primary"
          icon="send"
          className="portal-send-btn"
          title={t("portal.send")}
          onClick={() => setSending({ card: null })}
        >
          <span className="portal-act__words">{t("portal.send")}</span>
        </Button>
      )}
      {client && (
        <Button
          variant="primary"
          icon="plus"
          className="portal-newlist"
          aria-label={t("portal.plan.newList")}
          title={t("portal.plan.newList")}
          onClick={() => setNewList(true)}
        >
          {t("portal.detail.list")}
        </Button>
      )}
    </>
  );

  const moreButton = (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      icon="more"
      className="portal-tabs__more"
      aria-label={t("places.session.more")}
      title={t("places.session.more")}
    />
  );
  // The client's face as the header draws it: its group's (who spoke last, the Doug over its corner), else its mark.
  const who =
    client &&
    (group?.lastMessage && !logo ? (
      // The group's faces on a wide screen (desk.html); the client's letter tile on a phone (phone.html?s=crono).
      <>
        <span className="portal-head-faces">
          <ClientFaces last={group.lastMessage} rightHandId={rightHand?.id ?? null} />
        </span>
        <span className="portal-head-mark">
          <ClientMark client={client} logo={logo} color={color} size={36} />
        </span>
      </>
    ) : (
      <ClientMark client={client} logo={logo} color={color} size={36} />
    ));
  const moreItems = client && board.data && (
    <>
      <MenuItem icon="grid" onSelect={() => go({ client }, true)}>
        {t("places.header.stages")}
      </MenuItem>
      <MenuItem icon="check" onSelect={() => go({ client, tab: "posted" }, true)}>
        {`${t("portal.columns.posted")} · ${board.data.items.posted.length}`}
      </MenuItem>
      <MenuItem icon="info" onSelect={() => setLegend(true)}>
        {t("portal.plan.legend")}
      </MenuItem>
    </>
  );
  // The client page's menu: the board by stage, what was posted and the stages' legend; for who may change the board
  // also a new list, sending, and how the client is known (its colour, logo and name).
  const clientMenu = (trigger: ReactElement) =>
    client && changes ? (
      <ClientColorMenu client={client} onHidden={() => go({})} trigger={trigger}>
        {moreItems}
        <MenuSeparator />
        <MenuItem icon="plus" onSelect={() => setNewList(true)}>
          {t("portal.plan.newList")}
        </MenuItem>
        <MenuItem icon="send" onSelect={() => setSending({ card: null })}>
          {t("portal.send")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={production ? "calendar" : "layers"}
          onSelect={() => setMode.mutate({ client, mode: production ? "schedule" : "production" })}
        >
          {t(production ? "portal.production.useSchedule" : "portal.production.useProduction")}
        </MenuItem>
      </ClientColorMenu>
    ) : (
      <Menu align="end" label={t("places.session.more")} trigger={trigger}>
        {moreItems}
      </Menu>
    );
  return (
    <div className="page page--list portal">
      <PageHeader
        // The name the team gave the client, and on its Cronograma the tab's name as the line, as the mock
        // (docs/adr/doug-0055-redesign-vidro.md).
        title={client ? summary?.name || portalClientName(client) : t("portal.title")}
        meta={
          client
            ? tab === "plan"
              ? t(production ? "portal.production.tab" : "portal.plan.tab")
              : summary
                ? t("portal.open", { count: summary.open })
                : false
            : clients.length > 0
              ? `${portalCountWords(t, clients)} · ${t("portal.open", { count: totals.open })}`
              : t("portal.subtitle")
        }
        // The client's logo before its name, as the mock; the way back to every client shows on a phone (on a wide
        // screen the sidebar's Portal is it).
        lead={
          client && (
            <>
              <Button
                variant="ghost"
                iconOnly
                icon="chevronLeft"
                className="portal-back"
                aria-label={t("portal.allClients")}
                title={t("portal.allClients")}
                onClick={() => go({})}
              />
              {board.data
                ? clientMenu(
                    <button
                      type="button"
                      className="portal-head-who"
                      // Named for its client: "Mais" is the phone's "···" beside the tabs.
                      aria-label={`${summary?.name || portalClientName(client)} · ${t("places.session.more")}`}
                      title={t("places.session.more")}
                    >
                      {who}
                    </button>,
                  )
                : who}
            </>
          )
        }
        actions={actions}
      >
        {client && board.data && (
          <div className="portal-tabs" ref={tabsRow}>
            {/* The mock's Cronograma header (docs/adr/doug-0055-redesign-vidro.md): Cronograma | Materiais, then the
                schedule's Quadro | Calendário, and the board by stage beside them; what was posted is in "···". */}
            <Segmented
              label={portalClientName(client)}
              value={tab}
              onValueChange={(next) => {
                if (next === "plan" || next === "materials") go({ client, tab: next }, true);
                else if (next === "board") go({ client }, true);
              }}
              options={[
                {
                  value: "plan",
                  // On the materials, a card or a list dragged onto it goes back to the schedule (ADR 9001 §20).
                  label: (
                    <span data-drop-away={changes && tab === "materials" ? "plan" : undefined}>
                      {t(production ? "portal.production.tab" : "portal.plan.tabShort")}
                    </span>
                  ),
                },
                {
                  value: "materials",
                  // A card or a list dragged onto it from the board or the schedule goes to the materials.
                  label: (
                    <span data-drop-away={changes && tab !== "materials" ? "materials" : undefined}>
                      {t("places.header.materials")}
                    </span>
                  ),
                },
                // The board by stage stays a tab, so leaving it for the schedule or the materials is one click back, not the
                // portal and the client again. What was posted is reached from "···": while it is open it shows here as the
                // chosen tab, so the row always says where the page is.
                { value: "board", label: t("places.header.stages") },
                ...(tab === "posted" ? [{ value: tab, label: t("portal.columns.posted") }] : []),
              ]}
            />
            {/* "···" on a phone, at the header's top right as the mock; at a desk's width the client's face opens
                the same menu (the mock's row has no "···"). */}
            {clientMenu(moreButton)}
            {/* The schedule's two views, at the end of its tabs' row: its lists, or a calendar. */}
            {tab === "plan" && !production && (
              <Segmented
                className="portal-views"
                label={t("portal.plan.view")}
                value={view}
                onValueChange={(v) =>
                  go(v === "calendar" ? { client, tab: "plan", view: "calendar" } : { client, tab: "plan" }, true)
                }
                options={[
                  { value: "board", label: t("portal.plan.viewBoard") },
                  { value: "calendar", label: t("portal.plan.viewCalendar") },
                ]}
              />
            )}
          </div>
        )}
      </PageHeader>

      {off ? (
        <EmptyState size="page" icon="approve" title={t("portal.off.title")}>
          {t("portal.off.text")}
        </EmptyState>
      ) : (
        <>
          {tab !== "plan" && tab !== "materials" && <PortalNotices state={shown.data?.state} />}
          {shown.isLoading && <LoadingCards count={3} />}
          {shown.isError && !shown.data && <ErrorState error={shown.error} onRetry={() => void shown.refetch()} />}
          {!client &&
            overview.data &&
            (clients.length === 0 ? (
              <>
                <NoClients changes={changes} />
                {changes && <HiddenClients hidden={overview.data.hidden ?? []} />}
              </>
            ) : (
              <PortalHome clients={clients} hidden={changes ? (overview.data.hidden ?? []) : []} />
            ))}
          {client &&
            board.data &&
            (tab === "posted" ? (
              <PortalPosted client={client} items={board.data.items.posted} clientLinks={clientLinks} />
            ) : tab === "plan" || tab === "materials" ? (
              <PortalPlanTab
                key={tab}
                client={client}
                view={view}
                changes={changes}
                onOpen={openCard}
                onSend={(sent) => setSending({ card: sent })}
                section={tab === "materials" ? "materials" : "plan"}
                production={production}
                clientLinks={clientLinks}
              />
            ) : (
              <PortalBoard
                board={board.data}
                changes={changes}
                onOpen={openCard}
                onSend={(card) => setSending({ card })}
                clientLinks={clientLinks}
              />
            ))}
        </>
      )}

      {/* "New list": made first in the schedule, which then shows it; cards are made in the list itself. */}
      {client && (
        <NewListDialog
          open={newList}
          client={client}
          kind={tab === "materials" ? "materials" : "plan"}
          onClose={() => setNewList(false)}
          onMade={() => {
            setNewList(false);
            go({ client, tab: tab === "materials" ? "materials" : "plan" }, true);
          }}
        />
      )}
      {/* The stages' colours and the team's labels, from "···" (the mock's board has no legend at its foot). */}
      {client && (
        <Dialog
          open={legend}
          onOpenChange={setLegend}
          title={t("portal.plan.legend")}
          closeLabel={t("common.close")}
          width={560}
        >
          <DialogBody>{plan.data && <PlanLegend labels={plan.data.labels} changes={changes} />}</DialogBody>
        </Dialog>
      )}
      {/* A card opened, from the board or the schedule (`?card=<id>`): closed while it is being sent. */}
      {client && (
        <CardDetailDialog
          client={client}
          cardId={sending ? null : card}
          onClose={() => openCard(null)}
          onSend={(sent) => setSending({ card: sent })}
          clientLinks={clientLinks}
        />
      )}
      <SendDialog
        open={sending !== null}
        client={sending?.card?.client ?? client}
        clients={known}
        card={sending?.card ?? null}
        onClose={() => setSending(null)}
        clientLinks={clientLinks}
      />
    </div>
  );
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** The group a client is the room of: its key or name inside the group's name ("Café Aurora" in #cafe-aurora). */
function clientGroupOf(channels: readonly Channel[], client: string, name: string | null) {
  const keys = [plain(client), plain(name ?? "")].filter((k) => k.length >= 3);
  return channels.find((c) => {
    const here = [plain(c.name), plain(channelTitle(c))];
    return keys.some((k) => here.some((h) => h === k || h.includes(k)));
  });
}
