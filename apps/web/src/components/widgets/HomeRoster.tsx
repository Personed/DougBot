import { usePortalOverview } from "@talos/client";
import { channelTitle } from "@talos/client/lib/channel-name";
import { GROUP_MARK } from "@talos/client/lib/group-faces";
import { approvalPreviewLine, previewBody } from "@talos/client/lib/message-body";
import { clientRoomOf } from "@talos/client/lib/portal";
import { isRightHand } from "@talos/client/lib/right-hand";
import { shownName } from "@talos/client/lib/shown-name";
import { badgeCount, looksUnread } from "@talos/client/lib/unread";
import { Avatar, EmptyState, PageHeader, Segmented } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { AgentDoingLine } from "@/components/AgentDoingLine";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { ChannelPhoto } from "@/components/ProfilePhotoView";
import { ClientFaces } from "@/components/sidebar-helpers";
import { usePortalOn, useTeamFirst } from "@/components/sidebar-setup-hooks";
import { useConversationInbox } from "@/hooks/useConversationInbox";
import "./conversation-inbox.css";
import { useAgentPresence } from "@/hooks/usePresence";

/** The workspace's chats are available at the same address on every viewport. */
export function HomeRoster({
  unreadOnly = false,
  onFilter,
}: {
  unreadOnly?: boolean;
  onFilter?: (unread: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const { dir, channels, dms, unread, loading, error, retry } = useConversationInbox();
  const doug = dir.agents.find((a) => isRightHand(a));
  // Lime only while it works (the mock's "··· Montando o relatório semanal"); otherwise its role, muted.
  const working = useAgentPresence(doug?.id)?.work?.state === "working";
  // Clientes holds the clients' rooms (a group matched to one of this workspace's portal clients, `clientRoomOf`); the
  // other groups (#general, a team's HQs) are Grupos, as the sidebar's.
  const portalOn = usePortalOn();
  const overview = usePortalOverview(org.id, portalOn);
  const portalClients = overview.data?.clients;
  // The team, one row with its faces (the sidebar's Time on a phone): before the groups where there is no client yet (a
  // new workspace sees the team it just made on its first screen), after the clients' rooms otherwise.
  const teamFirst = useTeamFirst(org.id, false);
  const team = dir.agents.filter((a) => !isRightHand(a));
  const pinned = doug ? dms.find((d) => d.with.type === "agent" && d.with.id === doug.id) : undefined;
  const direct = dms
    .filter((d) => d !== pinned && (!unreadOnly || d.unread > 0))
    .sort((a, b) =>
      (b.lastMessage?.createdAt ?? b.openedAt ?? "").localeCompare(a.lastMessage?.createdAt ?? a.openedAt ?? ""),
    );
  const recent = channels
    .filter((c) => !unreadOnly || looksUnread(c))
    .sort((a, b) => (b.lastMessage?.createdAt ?? "").localeCompare(a.lastMessage?.createdAt ?? ""));
  const isClientRoom = (c: (typeof recent)[number]) => Boolean(portalClients && clientRoomOf(c, portalClients));
  // While the clients load, one list under a quiet bar (the sidebar's `pending`): the title never flips. A read that
  // failed is known too (no clients until a later read brings them): the bar never stays.
  const clientsKnown = !portalOn || portalClients !== undefined || overview.isError;
  const clients = clientsKnown ? recent.filter(isClientRoom) : recent;
  const groups = clientsKnown ? recent.filter((c) => !isClientRoom(c)) : [];
  const time = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  return (
    <div className="page conversation-inbox">
      {onFilter && (
        <PageHeader title={t("places.conversations")}>
          <Segmented
            label={t("places.conversations")}
            size="sm"
            value={unreadOnly ? "unread" : "all"}
            onValueChange={(value) => onFilter(value === "unread")}
            options={[
              { value: "all", label: t("ux.chatAll") },
              { value: "unread", label: t("notifications.filter.unread"), count: unread || undefined },
            ]}
          />
        </PageHeader>
      )}
      {error && <ErrorState error={error} onRetry={retry} />}
      {loading ? (
        <LoadingLine />
      ) : (
        !error &&
        (unreadOnly ? unread === 0 : !doug && channels.length === 0 && dms.length === 0) && (
          <EmptyState icon="message" title={t(unreadOnly ? "ux.chatNoneUnread" : "ux.chatNone")} />
        )
      )}
      <div className="vd-roster">
        {doug && (!unreadOnly || (pinned?.unread ?? 0) > 0) && (
          <section aria-label={t("places.fixed")}>
            <h2 className="vd-roster__title">{t("places.fixed")}</h2>
            <Link
              to="/org/$orgId/dm/agent/$agentId"
              params={{ orgId: org.id, agentId: doug.id }}
              className="vd-roster__row vd-roster__row--doug"
            >
              <AgentAvatar agentId={doug.id} name={shownName(doug.name)} size="md" />
              <span className="vd-roster__text">
                <b>{shownName(doug.name)}</b>
                {working ? (
                  <AgentDoingLine agentId={doug.id} className="vd-roster__doing" askStep />
                ) : (
                  <small>{doug.role}</small>
                )}
              </span>
              {!!pinned?.unread && <span className="vd-roster__count">{badgeCount(pinned.unread)}</span>}
            </Link>
          </section>
        )}
        {!unreadOnly && teamFirst && <TeamRow agents={team} />}
        {direct.length > 0 && (
          <section aria-label={t("ux.chatDirect")}>
            <h2 className="vd-roster__title">{t("ux.chatDirect")}</h2>
            {direct.map((d) => {
              const who = d.with;
              const agent = who.type === "agent" ? dir.agentById.get(who.id) : undefined;
              const person = who.type === "person" ? dir.memberById.get(who.id) : undefined;
              const name = shownName(agent?.name ?? person?.name ?? who.id);
              const last = d.lastMessage;
              const row = (
                <>
                  {agent ? (
                    <AgentAvatar agentId={agent.id} name={name} size="md" />
                  ) : (
                    person && <PersonAvatar id={person.userId} name={name} size="md" />
                  )}
                  <span className="vd-roster__text">
                    <b>{name}</b>
                    {last && <small>{previewBody(t, last.body, last.meta ?? null, last.mediaKind)}</small>}
                  </span>
                  <span className="vd-roster__end">
                    {last && <small>{time(last.createdAt)}</small>}
                    {!!d.unread && <span className="vd-roster__count">{badgeCount(d.unread)}</span>}
                  </span>
                </>
              );
              return agent ? (
                <Link
                  className="vd-roster__row"
                  key={d.channelId}
                  to="/org/$orgId/dm/agent/$agentId"
                  params={{ orgId: org.id, agentId: agent.id }}
                >
                  {row}
                </Link>
              ) : (
                person && (
                  <Link
                    className="vd-roster__row"
                    key={d.channelId}
                    to="/org/$orgId/dm/person/$userId"
                    params={{ orgId: org.id, userId: person.userId }}
                  >
                    {row}
                  </Link>
                )
              );
            })}
          </section>
        )}
        {[
          { key: "clients", title: clientsKnown ? t("places.clients") : null, list: clients },
          { key: "groups", title: t("shell.channels"), list: groups },
        ].map(
          ({ key, title, list }) =>
            list.length > 0 && (
              <section key={key} aria-label={title ?? t("common.loadingList")}>
                {title ? (
                  <h2 className="vd-roster__title">{title}</h2>
                ) : (
                  <span className="vd-roster__title sidebar__label--wait" aria-hidden="true" />
                )}
                {list.map((c) => {
                  const last = c.lastMessage;
                  const body = last
                    ? approvalPreviewLine(
                        previewBody(t, last.preview, last.meta ?? null, last.mediaKind),
                        t("approval.group"),
                      )
                    : (c.topic ?? "");
                  const unread = looksUnread(c) ? (c.unreadCount ?? 0) : 0;
                  const title = channelTitle(c);
                  return (
                    <Link
                      key={c.id}
                      to="/org/$orgId/c/$channelId"
                      params={{ orgId: org.id, channelId: c.id }}
                      className="vd-roster__row"
                    >
                      {/* Who spoke last stands for a client's room only: any other group is its photo or a round "#",
                        never a person's face nor its name's first letter (`groupFaces`). */}
                      {last && key === "clients" && clientsKnown ? (
                        <ClientFaces last={last} rightHandId={doug?.id ?? null} />
                      ) : c.icon ? (
                        <ChannelPhoto icon={c.icon} size={36} />
                      ) : (
                        <Avatar name={title} initials={GROUP_MARK} size="md" />
                      )}
                      <span className="vd-roster__text">
                        <b>{title}</b>
                        {body && (
                          <small>
                            {last?.authorType === "person" && last.authorId === me.user.id
                              ? `${t("shell.you")}: ${body}`
                              : last?.authorName
                                ? `${shownName(last.authorName)}: ${body}`
                                : body}
                          </small>
                        )}
                      </span>
                      <span className="vd-roster__end">
                        {last && <small>{time(last.createdAt)}</small>}
                        {unread > 0 && <span className="vd-roster__count">{badgeCount(unread)}</span>}
                      </span>
                    </Link>
                  );
                })}
              </section>
            ),
        )}
        {!unreadOnly && !teamFirst && <TeamRow agents={team} />}
      </div>
    </div>
  );
}

/** How many faces the team's row shows before its count says the rest. */
const TEAM_FACES = 4;

/** "Seu time": the agents' first faces and how many they are; Equipe opens on a press. */
function TeamRow({ agents }: { agents: { id: string; name: string }[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  if (agents.length === 0) return null;
  return (
    <section aria-label={t("places.yourTeam")}>
      <h2 className="vd-roster__title">{t("places.yourTeam")}</h2>
      <Link to="/org/$orgId/team" params={{ orgId: org.id }} className="vd-roster__row vd-roster__row--team">
        <span className="vd-roster__faces" aria-hidden="true">
          {agents.slice(0, TEAM_FACES).map((a) => (
            <AgentAvatar key={a.id} agentId={a.id} name={shownName(a.name)} size="sm" />
          ))}
        </span>
        <span className="vd-roster__text">
          <b>
            {agents
              .slice(0, 3)
              .map((a) => shownName(a.name))
              .join(", ")}
          </b>
          <small>{t("sidebarAgents.count", { count: agents.length })}</small>
        </span>
      </Link>
    </section>
  );
}
