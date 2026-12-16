import type { DmTarget } from "@talos/client";
import { addDm, useDms } from "@talos/client";
import { audienceNotice, canTalk, seesDetails } from "@talos/client/lib/audience";
import { isGone } from "@talos/client/lib/errors";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isRightHand, rightHandSeenKey } from "@talos/client/lib/right-hand";
import { shownName } from "@talos/client/lib/shown-name";
import { labShape } from "@talos/client/lib/simple-mode";
import { Avatar, Button, EmptyState, MenuItem } from "@talos/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ChannelSkeleton } from "@/chat/ChannelSkeleton";
import { AudienceChip } from "@/components/AgentAudience";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentDoingLine } from "@/components/AgentDoingLine";
import { useAgentPanelShown, useOpenAgentPanel } from "@/components/agent-panel-context";
import { useSetupSteps } from "@/components/agent-setup-steps";
import { LabModelPickerButton } from "@/components/ai/LabModelPicker";
import { ModelPickerButton } from "@/components/ai/ModelPicker";
import { ConversationPill } from "@/components/ConversationPill";
import { ComputerButton } from "@/components/computer/ComputerDialog";
import { ErrorState } from "@/components/Loading";
import { SessionTabs } from "@/components/lab/SessionTabs";
import { COMPACT_QUERY, NavBack, useMediaQuery } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { ProfileTrigger } from "@/components/ProfileTrigger";
import { LetMeTalkButton } from "@/components/ReachLines";
import { focusSearchSoon, HeaderSearch } from "@/components/search/HeaderSearch";
import { AgentTasksPill } from "@/components/tasks/AgentTasksPanel";
import { requestHeaderSearch } from "@/hooks/header-search-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useHeaderSearch } from "@/hooks/useWorkspaceSearch";
import { rightHandSeen } from "@/lib/storage";
import { ChannelPage, type DmSideControl } from "./ChannelPage";

const LazyAgentSetupIntro = lazy(() => import("@/components/AgentSetup").then((m) => ({ default: m.AgentSetupIntro })));
const LazyRightHandIntro = lazy(() =>
  import("@/components/RightHandIntro").then((m) => ({ default: m.RightHandIntro })),
);

/** A direct message with an agent or a person: the channel layout with its own header and empty state. */
export function DmPage({ target, focusMessageId }: { target: DmTarget; focusMessageId?: string }) {
  const { t } = useTranslation();
  const headerSearch = useHeaderSearch();
  useEffect(() => {
    requestHeaderSearch();
  }, []);
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const dir = useDirectory(org.id);
  const dms = useDms(org.id);
  const kind = "agentId" in target ? "agent" : "person";
  const id = "agentId" in target ? target.agentId : target.userId;
  const knownDm = dms.data?.find((d) => d.with.type === kind && d.with.id === id);
  const dm = useQuery({
    queryKey: ["org", org.id, "dm", kind, id],
    queryFn: async () => {
      const res = await api.dms.open(org.id, target);
      // A DM opened for the first time is in the DM list from its own answer: its search holds to it.
      if (res.dm) addDm(qc, org.id, res.dm);
      return res;
    },
    initialData: knownDm ? { channelId: knownDm.channelId, dm: knownDm } : undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const agent = "agentId" in target ? dir.agentById.get(target.agentId) : undefined;
  const person = "userId" in target ? dir.memberById.get(target.userId) : undefined;
  const stored = agent?.name ?? person?.name ?? knownDm?.with.name ?? "";
  // An agent named in capitals reads as a name here as in its row and its messages (`shownName`).
  const name = "agentId" in target ? shownName(stored) : stored;
  const rightHand = isRightHand(agent);
  // A new agent's setup checklist (ADR 0155 §2) for whoever sets it up: its greeting and the checklist on top.
  const setup = useSetupSteps(agent).length > 0;
  // Its DM is open, from its row or any other way in: its row's "Novo" goes.
  // A phone keeps the DM's header line to the role (see `sideSays`).
  const compact = useMediaQuery(COMPACT_QUERY);
  useEffect(() => {
    if (rightHand) rightHandSeen.mark(rightHandSeenKey(me.user.id, org.id));
  }, [rightHand, me.user.id, org.id]);

  if (dm.isError) {
    // An old link to an archived agent, or to someone who left: gone, said as the agent's and channel's pages say it.
    const toAgent = "agentId" in target;
    return (
      <main className="shell__main">
        <div className="page page--mid">
          {isGone(dm.error) ? (
            <EmptyState icon={toAgent ? "agent" : "person"}>
              {toAgent ? t("agent.notFound") : t("errors.said.notInWorkspace")}
            </EmptyState>
          ) : (
            <ErrorState error={dm.error} onRetry={() => void dm.refetch()} />
          )}
        </div>
      </main>
    );
  }
  if (!dm.data || (!agent && !person && !knownDm && dir.loading)) return <ChannelSkeleton dm={kind} />;

  const owner = agent?.ownerUserId ? dir.memberById.get(agent.ownerUserId) : undefined;
  const role = agent ? agent.role || `@${agent.handle}` : "";
  // The right hand (ADR 0137) says what it is and whose permissions it acts with, never an owner, nor a model: each
  // person's DM with it thinks with their own AI, shown with its maker's logo in the side panel's Como pensa.
  const agentLine = agent
    ? rightHand
      ? `${t("rightHand.label")} · ${t("rightHand.actsAsYou")}`
      : owner
        ? t("dm.subtitle", { role, owner: owner.name })
        : t("dm.subtitleNoOwner", { role })
    : undefined;
  const header = ({
    onSearch,
    side,
    searching,
  }: {
    onSearch: () => void;
    side: DmSideControl | null;
    searching: boolean;
  }) => {
    // The agent's panel open beside the conversation already shows its owner and how it thinks: the header keeps its role.
    // On a phone the line keeps the role alone too: the rest is one tap away, on the agent's page.
    const sideSays = Boolean(side?.open && side.docked) || compact;
    const talkableAgent = Boolean(agent && canTalk(agent));
    const hasRightHand = dir.agents.some(isRightHand);
    // The lab's header (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): who it is with as a pill, the
    // conversation's sessions as tabs with "+" for a new one, then how the agent thinks and the side panel's toggle.
    if (labShape(org))
      return (
        <header className="channel__header lab-head">
          <NavBack />
          <DmWho agentId={agent?.id} userId={person?.userId} label={t("profile.of", { name })} tip={agentLine}>
            <div className="dm-who__text lab-head__pill">
              {agent ? (
                <AgentAvatar agentId={agent.id} name={agent.name} size="xs" />
              ) : (
                <Avatar name={name} imageUrl={person?.image} size="xs" />
              )}
              <h1 className="channel__title lab-head__name">{name}</h1>
            </div>
          </DmWho>
          {talkableAgent && agent && <SessionTabs channelId={dm.data.channelId} name={name} />}
          <div className="lab-head__end">
            {/* The model picker stays in calm chat too (docs/adr/doug-0046, addendum 2026-12-09): which AI answers is
                a choice the person makes, not a trace of the work. */}
            {talkableAgent && agent && <LabModelPickerButton agent={agent} className="lab-head__brain" />}
            {side && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="sidebar"
                className="channel__icon dm-side-toggle"
                aria-label={t("agentSide.label")}
                aria-pressed={side.open}
                title={t(side.open ? "agentSide.hide" : "agentSide.show")}
                onClick={side.toggle}
              />
            )}
          </div>
        </header>
      );
    return (
      <header className="channel__header">
        <NavBack />
        {/* Who it is with and the header's glyphs: the glyphs go under a name that can't keep its line beside them. */}
        <div className="ac-actline channel__line">
          <DmWho agentId={agent?.id} userId={person?.userId} label={t("profile.of", { name })} tip={agentLine}>
            <div className="dm-who__text">
              {agent ? (
                <AgentAvatar agentId={agent.id} name={agent.name} />
              ) : (
                <Avatar name={name} imageUrl={person?.image} />
              )}
              <h1 className={agent || person ? "channel__title ac-captop" : "channel__title"}>
                <span className="channel__name">{name}</span>
                {agent && <AudienceChip agent={agent} />}
              </h1>
              {agent && <AgentDoingLine agentId={agent.id} />}
              {agent && (
                <span
                  className="channel__topic channel__topic--line channel__topic--role"
                  data-right-hand={rightHand || undefined}
                >
                  {rightHand
                    ? // Doug: a phone keeps the right hand's line to what it is, as it keeps every agent's to its role.
                      // With the rest the line took the whole row and the header's glyphs went under it, a second
                      // row of glass; whose permissions it acts with is one tap away, on its page.
                      compact
                      ? t("rightHand.label")
                      : `${t("rightHand.label")} · ${t("rightHand.actsAsYou")}`
                    : // Doug: with the side panel open beside the chat, its Responsável and Como pensa say the rest.
                      sideSays
                      ? role
                      : owner
                        ? t("dm.subtitle", { role, owner: owner.name })
                        : t("dm.subtitleNoOwner", { role })}
                </span>
              )}
              {person && <span className="channel__topic">{person.email}</span>}
            </div>
          </DmWho>
          <div className="channel__acts">
            {/* Its tasks (ADR 0128), while it has any: they open in the side panel. */}
            {/* The docked pane's "Agora" already shows its work (the mock's header has only the toggle and the pill). */}
            {agent && !side?.docked && <AgentTasksPill />}
            {/* The sidebar has the computer: only a line of turns waiting for it still shows here. A viewer of its public
              card gets the sidebar's head alone, so the way in stays for one who may still watch the computer. */}
            {/* Doug: the header leaves how it thinks to the side panel's Como pensa while that panel says it (open
              beside the chat, or one tap away on a phone), so the line of glyphs keeps to one row. */}
            {agent && !rightHand && !sideSays && <ModelPickerButton agent={agent} className="channel__brain" />}
            {agent && !rightHand && <ComputerButton agent={agent} queueOnly={side?.docked && seesDetails(agent)} />}
            {/* The same field as a channel's, held to this DM. */}
            <HeaderSearch channelId={dm.data.channelId} onOpen={onSearch} searching={searching} dm />
            {/* New session and "···" (docs/adr/doug-0055-redesign-vidro.md); sessions and Doug phone calls only for reachable agents. */}
            <ConversationPill
              channelId={dm.data.channelId}
              sessions={talkableAgent}
              phoneCalls={talkableAgent && hasRightHand}
              more={
                <MenuItem icon="search" onSelect={() => focusSearchSoon(headerSearch?.field)}>
                  {t("places.header.search")}
                </MenuItem>
              }
            />
            {/* Details on the right, after "···" (the owner, 24 November 2026); the pane closes from inside too. */}
            {side && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="sidebar"
                className="channel__icon dm-side-toggle"
                aria-label={t("agentSide.label")}
                aria-pressed={side.open}
                title={t(side.open ? "agentSide.hide" : "agentSide.show")}
                onClick={side.toggle}
              />
            )}
          </div>
        </div>
      </header>
    );
  };
  return (
    <ChannelPage
      channelId={dm.data.channelId}
      focusMessageId={focusMessageId}
      fallback={{
        id: dm.data.channelId,
        name,
        topic: "",
        visibility: "private",
        isMember: true,
        createdAt: "",
      }}
      chrome={{
        header,
        composerTarget: name,
        ...(rightHand && agent
          ? {
              composerLabel: `${t("channel.composerDm")} · ${t("rightHand.composerHint")}`,
              intro: (
                <Suspense fallback={null}>
                  <LazyRightHandIntro agent={agent} channelId={dm.data.channelId} />
                </Suspense>
              ),
            }
          : setup && agent
            ? {
                intro: (
                  <Suspense fallback={null}>
                    <LazyAgentSetupIntro agent={agent} />
                  </Suspense>
                ),
                introAfterLoad: true,
              }
            : {}),
        dmAgentId: agent?.id,
        dmPersonId: person?.userId,
        locked:
          agent && !canTalk(agent)
            ? audienceNotice(t, agent, (uid) => dir.memberById.get(uid)?.name, dir.roleName)
            : undefined,
        lockedAction: agent ? <LetMeTalkButton agent={agent} /> : undefined,
        emptyText: agent ? t("dm.emptyAgent", agentGrammar(agent.name, name)) : undefined,
        emptyTitle: agent ? t("chat.sayHiAgent", agentGrammar(agent.name, name)) : t("chat.sayHiPerson", { name }),
      }}
    />
  );
}

/**
 * Who the DM is with, as one button: an agent's page in the panel beside the conversation, a person's profile card
 * (as their name in a message opens). The button lies over the face and lines so the name stays the page's heading.
 */
function DmWho({
  agentId,
  userId,
  label,
  tip,
  children,
}: {
  agentId?: string;
  userId?: string;
  label: string;
  /** The agent's line whole: under the name it keeps one line and may end in "…". */
  tip?: string;
  children: ReactNode;
}) {
  const openPanel = useOpenAgentPanel();
  const shown = useAgentPanelShown();
  return (
    <div className="dm-who">
      {children}
      {agentId ? (
        <button
          type="button"
          className="profile-trigger dm-who__hit"
          aria-label={label}
          aria-expanded={shown === agentId}
          title={tip}
          onClick={() => openPanel?.(agentId)}
        />
      ) : userId ? (
        <ProfileTrigger actor={{ type: "person", id: userId }} label={label} className="dm-who__hit">
          {null}
        </ProfileTrigger>
      ) : null}
    </div>
  );
}
