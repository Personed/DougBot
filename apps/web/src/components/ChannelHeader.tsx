import type { Agent, Channel, Member, PortalClientSummary } from "@talos/client";
import { usePortalOverview } from "@talos/client";
import { channelTitle } from "@talos/client/lib/channel-name";
import { groupFaces } from "@talos/client/lib/group-faces";
import { isRightHand } from "@talos/client/lib/right-hand";
import { shownName } from "@talos/client/lib/shown-name";
import { Icon, MenuCheckboxItem, MenuItem } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ChannelPinsButton } from "@/components/ChannelPins";
import { ConversationPill } from "@/components/ConversationPill";
import { ChannelComputers } from "@/components/computer/CrossMachine";

const LazyQueueButton = lazy(() => import("@/components/ComputerQueue").then((m) => ({ default: m.QueueButton })));

import { useChannelMenu } from "@/components/entity-menus";
import { NavBack } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { ChannelPhoto } from "@/components/ProfilePhotoView";
import { focusSearchSoon, HeaderSearch } from "@/components/search/HeaderSearch";
import { usePortalOn } from "@/components/sidebar-setup-hooks";
import { ChannelThreadsButton } from "@/components/threads/ThreadLines";
import { useDirectory } from "@/hooks/useDirectory";
import { useHeaderSearch } from "@/hooks/useWorkspaceSearch";
import { entityMenu } from "@/lib/entity-menu";
import "./channel-header.css";

/**
 * A channel's header, as Discord's: `#` and the name, the topic beside it while it fits whole, then icon buttons
 * (threads with their count, pins, the channel's settings, members) and the workspace search's icon.
 */
export function ChannelHeader({
  channel,
  isMember,
  queueMachine,
  people,
  agents,
  onDetails,
  onSearch,
  searching,
  membersOpen,
  onMembers,
}: {
  channel: Channel;
  isMember: boolean;
  /** The computer the channel's agents share: who waits in line for it shows first. */
  queueMachine: string | null;
  people: Member[];
  agents: Agent[];
  /** The cog: the channel's details dialog (description, members, archive…). */
  onDetails: () => void;
  /** Enter in the search: its results in the panel. */
  onSearch: () => void;
  /** Its results are showing: the search stays open. */
  searching: boolean;
  /** The members column (a sheet on a phone) is showing. */
  membersOpen: boolean;
  onMembers: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const hasRightHand = dir.agents.some(isRightHand);
  const search = useHeaderSearch();
  const [opened, setOpened] = useState<"threads" | "pins" | null>(null);
  const client = usePortalClientOf(channel);
  const channelEntries = useChannelMenu();
  // The mock's header (docs/adr/doug-0055-redesign-vidro.md): two of its agents' faces, and who is in it under the
  // name ("Rosa, Sony, Doug, você e Bruno"), the agents first; the topic is the name's tooltip and the details'.
  // The team's agents first, the Doug after them (the mock's "Rosa, Sony, Doug…" and its two faces, Rosa's and Sony's).
  const team = [...agents.filter((a) => !isRightHand(a)), ...agents.filter((a) => isRightHand(a))];
  // Two of them, else the "#": one face alone reads as a conversation with that one (`groupFaces`).
  const faces = groupFaces(agents, { photo: Boolean(channel.icon), isDoug: isRightHand });
  const names = [
    ...team.map((a) => shownName(a.name)),
    ...people.map((p) => (p.userId === me.user.id ? t("common.you") : p.name)),
  ];
  const shownNames = names.length > 5 ? [...names.slice(0, 4), `+${names.length - 4}`] : names;
  const who = names.length
    ? new Intl.ListFormat(i18n.language, { style: "long", type: "conjunction" }).format(shownNames)
    : null;
  const settings = t("shell.sidebarMenu.channelSettings");
  const total = people.length + agents.length;
  return (
    <header className="channel__header">
      <NavBack />
      <div className="ac-actline channel__line">
        <div className="channel__head-text" {...entityMenu(() => channelEntries(channel))}>
          {faces.length > 0 && (
            <span className="channel__faces" aria-hidden="true">
              {faces.map((a) => (
                <AgentAvatar key={a.id} agentId={a.id} name={shownName(a.name)} size="sm" />
              ))}
            </span>
          )}
          <h1
            className="channel__title"
            title={
              [channel.displayName ? `#${channel.name}` : null, channel.topic].filter(Boolean).join(" · ") || undefined
            }
          >
            {channel.icon ? (
              <ChannelPhoto icon={channel.icon} size={20} className="channel__title-photo" />
            ) : (
              faces.length === 0 && <Icon name="channel" className="channel__title-hash" />
            )}
            <span>{channelTitle(channel)}</span>
            <Icon name="chevronRight" size={14} className="channel__title-more" />
          </h1>
          {who ? (
            <span className="channel__topic channel__who">
              <span>{who}</span>
            </span>
          ) : (
            channel.topic && (
              <span className="channel__topic">
                <span>{channel.topic}</span>
              </span>
            )
          )}
          {/* The whole head opens the group's details (its description, members and settings), as a DM's opens the
              agent's page (the owner, 24 November 2026). Over the head, so the heading stays a heading. */}
          <button
            type="button"
            className="channel__head-hit"
            aria-label={settings}
            title={settings}
            onClick={onDetails}
          />
        </div>
        <div className="channel__acts">
          {/* Its agents' computers, when they work on two or more (docs/adr/doug-0160-cross-machine-agent-channels.md). */}
          {isMember && <ChannelComputers channelId={channel.id} />}
          {queueMachine && (
            <Suspense fallback={null}>
              <LazyQueueButton machineId={queueMachine} />
            </Suspense>
          )}
          {/* The mock's header (docs/adr/doug-0055-redesign-vidro.md): a client's group shows its portal and its
              Cronograma, then the glass pill; threads, pins, the group's settings, members and the search are in its
              "···" (nothing lost, moved), opening where their icons did. */}
          {client && (
            <>
              <Link
                to="/org/$orgId/portal"
                params={{ orgId: org.id }}
                search={{ client: client.client }}
                className="vd-headpill"
              >
                <Icon name="portalHouse" size={16} />
                {t("places.header.portal")}
              </Link>
              <Link
                to="/org/$orgId/portal"
                params={{ orgId: org.id }}
                search={{ client: client.client, tab: "plan" }}
                className="vd-headpill"
              >
                <Icon name="issues" size={16} />
                {t("places.header.plan")}
              </Link>
            </>
          )}
          {isMember && (
            <ChannelThreadsButton
              channelId={channel.id}
              channelName={channel.name}
              control={{ open: opened === "threads", onOpenChange: (o) => setOpened(o ? "threads" : null) }}
            />
          )}
          {isMember && (
            <ChannelPinsButton
              channelId={channel.id}
              channelName={channel.name}
              control={{ open: opened === "pins", onOpenChange: (o) => setOpened(o ? "pins" : null) }}
            />
          )}
          {isMember && <HeaderSearch channelId={channel.id} onOpen={onSearch} searching={searching} />}
          {isMember ? (
            <ConversationPill
              channelId={channel.id}
              sessions={false}
              phoneCalls={agents.length > 0 && hasRightHand}
              more={
                <>
                  {/* After the menu has closed and handed the focus back to "···": then the field takes it. */}
                  <MenuItem icon="search" onSelect={() => focusSearchSoon(search?.field)}>
                    {t("places.header.search")}
                  </MenuItem>
                  <MenuItem icon="thread" onSelect={() => setOpened("threads")}>
                    {t("threads.popover.title")}
                  </MenuItem>
                  <MenuItem icon="pin" onSelect={() => setOpened("pins")}>
                    {t("channel.header.pins")}
                  </MenuItem>
                  {total > 0 && (
                    // Its count as the icon had it, checked while the column shows; after the menu closes and gives
                    // the focus back to "···", so the phone's sheet returns it there.
                    <MenuCheckboxItem
                      icon="members"
                      checked={membersOpen}
                      closes
                      onCheckedChange={() => setTimeout(onMembers, 0)}
                    >
                      {t("channel.membersButton", { count: total })}
                    </MenuCheckboxItem>
                  )}
                  <MenuItem icon="cog" onSelect={() => setTimeout(onDetails, 0)}>
                    {settings}
                  </MenuItem>
                </>
              }
            />
          ) : (
            <>
              <button
                type="button"
                className="ac-btn ac-btn--ghost ac-btn--icon channel__icon channel__cog"
                aria-label={settings}
                title={settings}
                onClick={onDetails}
              >
                <Icon name="cog" />
              </button>
              {total > 0 && (
                <button
                  type="button"
                  className="ac-btn ac-btn--ghost ac-btn--icon channel__icon channel__members-toggle"
                  aria-label={t("channel.membersButton", { count: total })}
                  aria-pressed={membersOpen}
                  title={t(membersOpen ? "channel.header.hideMembers" : "channel.header.showMembers")}
                  onClick={onMembers}
                >
                  <Icon name="members" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </header>
  );
}

/** Letters and digits only, no accents, lower case: "Café Aurora" and "cafe-aurora" read alike. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * The portal client a group is the room of (docs/adr/doug-0055-redesign-vidro.md): no column ties them, so a client
 * whose name or key the group's name holds ("Café Aurora" in #cafe-aurora); none where the portal is off or nothing
 * matches, and then the header shows no pills.
 */
function usePortalClientOf(channel: Channel): PortalClientSummary | null {
  const { org } = useOrg();
  const on = usePortalOn();
  const overview = usePortalOverview(org.id, on);
  if (!on) return null;
  const here = [plain(channel.name), plain(channelTitle(channel))];
  return (
    (overview.data?.clients ?? []).find((c) => {
      const keys = [plain(c.client), plain(c.name ?? "")].filter((k) => k.length >= 3);
      return keys.some((k) => here.some((h) => h === k || h.includes(k)));
    }) ?? null
  );
}
