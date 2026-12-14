import {
  useAgentAccess,
  useAgentBrain,
  useAgentDetail,
  useAgentForYou,
  useAgentSkills,
  useAiStatus,
  useApi,
  useLiveVoice,
  useMemory,
  useModels,
  useRoutines,
  useTeam,
  useUsage,
} from "@talos/client";
import { editsAgent, listsAgent, managesAgent, seesDetails } from "@talos/client/lib/audience";
import { resolveBotState } from "@talos/client/lib/bot-state";
import { brainLine } from "@talos/client/lib/brain";
import { formatPercent } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { agentPlan, aiStateOf } from "@talos/client/lib/no-ai";
import { can } from "@talos/client/lib/permissions";
import { planMeterText, usageShown } from "@talos/client/lib/plan-usage";
import { isRightHand, rightHandOf } from "@talos/client/lib/right-hand";
import { exactAi, exactAiLine, showsAdvanced } from "@talos/client/lib/simple-mode";
import { supervisorOf } from "@talos/client/lib/team-views";
import { planLine } from "@talos/ui/plan-state";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAgentLiveBotState } from "@/agent/bot-live-state";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, IconButton, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { openChangeAi } from "../ai/ChangeAiSheet";
import { openConnectAi } from "../ai/NoAiCard";
import { usePlanHold } from "../ai/parts";
import { useCalls } from "../call/CallProvider";
import { rightHandRole } from "../chat/header-line";
import { LetMeTalkButton } from "../chat/ReachLines";
import { useOpenDm } from "../new/useOpenDm";
import { openRightHandSettings } from "../right-hand/SettingsScreen";
import { useColors, useDirectory, useErrorToast, useMeId, useNow, useOrgId, useWhen } from "../shared/hooks";
import { agentLook, genderOf } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";
import { PushedHeader } from "../shared/parts";
import { useWorkingNow } from "../shared/queries";
import { useAgentProfileStatus } from "../status/hooks";
import { agentTasksHref } from "../task-manager/logic";
import { openAgentUsage } from "../usage/UsageScreen";
import { openAgentLook } from "./AgentLookScreen";
import { openAgentMail, useAgentMailRow } from "./AgentMailScreen";
import { openAgentPermissions, openAgentSettings, openAgentSkills, useAskDoug, useRemoveAgent } from "./elsewhere";
import { HouseAwayNote, useHouseRow } from "./HouseTexts";
import { openAgentAccess, openAgentInstructions } from "./InstructionsScreen";
import { monthShare, todayRows } from "./lite";
import {
  agentRoutinesCount,
  aiValue,
  canUse,
  didLines,
  enabledSkillsCount,
  permissionsSummary,
  plainRole,
  spendOf,
  spendWords,
} from "./logic";
import { type ProfileMenuSection, type ProfileSimple, type ProfileToday, ProfileView } from "./ProfileView";
import { workTitle } from "./work";

/**
 * An agent's profile on the phone, kept light (the full setup is the website's, or the right hand's in words): its
 * face, name, what it does and what it is on now, Ligar / Tarefas / Ajustes, what it can use, its month and who it
 * answers to (read only), its day, and Conversar. Someone it doesn't answer sees what it is on and can ask for access.
 * In simple mode (docs/adr/doug-0045-simple-mode.md) four blocks come first, O que faz, Pode usar, IA and Gasto, and
 * the rest is under "Avançado".
 */
export function AgentProfileScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const agent = useDirectory().anyAgent(id);
  // No longer in the team (archived or deleted): its messages name it, it has no profile.
  if (agent?.former) {
    return (
      <View style={[styles.screen, { backgroundColor: c.bg }]}>
        <PushedHeader title={agent.name} solid={false} />
        <EmptyState icon="agent" title={t("profile.former")} />
      </View>
    );
  }
  return <Profile id={id} />;
}

function Profile({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const api = useApi();
  const dir = useDirectory();
  const org = useOrg().org;
  const now = useNow();
  const when = useWhen();
  const failed = useErrorToast();
  const openDm = useOpenDm();
  const askDoug = useAskDoug();
  const calls = useCalls();
  const voice = useLiveVoice(orgId);
  const insets = useSafeAreaInsets();
  const agent = dir.agentById.get(id);
  const houseRow = useHouseRow(agent?.houseInstructions);
  const mailRow = useAgentMailRow(id, Boolean(agent) && managesAgent(agent));
  // Someone it doesn't answer (not its owner, not an admin) sees only its public card: no tools or month.
  const details = seesDetails(agent);
  const rightHand = isRightHand(agent);
  const doug = rightHandOf(dir.agents);
  const dougName = doug?.name ?? "Doug";
  const detail = useAgentDetail(orgId, id);
  const access = useAgentAccess(orgId, id, details);
  const skills = useAgentSkills(orgId, id, details && !rightHand);
  const routines = useRoutines(orgId);
  const usage = useUsage(orgId);
  const forYou = useAgentForYou(orgId, id);
  const team = useTeam(orgId).data?.agents ?? [];
  const work = useWorkingNow().filter((w) => w.agentId === id);
  const status = useAgentProfileStatus(id, agent?.name ?? "");
  const held = usePlanHold(orgId, org) !== null;
  const aiStatus = useAiStatus(orgId).data;
  const noAi = !held && aiStateOf(aiStatus, id) === "no_ai";
  const meId = useMeId();
  const simpleMode = !showsAdvanced(org);
  // Who may change it, as on the web: its instructions and access for who manages agents, its AI also for its owner.
  const manages = can(org, "manage_agents");
  const picksAi = manages || Boolean(meId && agent?.ownerUserId === meId);
  const models = useModels().data?.models;
  // The effort is in "Quem pensa", which only its owner and admins load.
  const brainSetting = useAgentBrain(orgId, id, picksAi && !rightHand).data;
  const memory = useMemory(orgId, id);

  const look = agentLook(agent);
  const name = agent?.name ?? detail.data?.name ?? "";
  const { removing, chooseRemove } = useRemoveAgent(id, name);
  const ownerId = agent?.ownerUserId ?? null;
  const roleName = (agent?.role || detail.data?.role || "").trim();
  const plain = plainRole(agent?.instructions || detail.data?.instructions);
  // One line under the name (the mockup's "Faz as capas e posts do estúdio"): what it does in plain words, else its
  // role's name; the right hand's one role word, as its conversation's header and its "···" sheet say it.
  const role = rightHand ? (rightHandRole(roleName, t("rightHand.label")) ?? null) : plain || roleName || null;

  // "Este mês": on a plan its busiest window, else the budget (ADR 0063 §5); the usage page has the rest.
  const shown = usageShown(agent?.brain, detail.data?.budgetUsedPercent ?? 0);
  const planNow = shown.plan ? planLine(shown.plan.usage, planMeterText(t, i18n.language), now) : null;
  const spend =
    detail.data && shown.budget
      ? spendOf({
          budgetUsedPercent: detail.data.budgetUsedPercent,
          monthlyBudgetUsd: detail.data.monthlyBudgetUsd ?? null,
          ...(detail.data.defaultBudgetUsd !== undefined ? { defaultBudgetUsd: detail.data.defaultBudgetUsd } : {}),
          usage: usage.data?.find((u) => u.agentId === id) ?? null,
        })
      : null;
  const share = monthShare({ planUsed: planNow?.top?.used ?? null, spend });

  const teamAgent = team.find((a) => a.id === id);
  const boss = teamAgent ? supervisorOf(teamAgent, team) : null;
  const bossAgent = boss ? dir.agentById.get(boss.id) : undefined;

  const did = didLines(forYou.data?.items);
  const openDid = (href: (typeof did)[number]["href"]) => {
    if (!href) return;
    if (href.kind === "issue") router.push(`/issues/${href.number}`);
    else if (href.kind === "chat")
      router.push({
        pathname: "/chat/[channelId]",
        params: { channelId: href.channelId, ...(href.threadId ? { thread: href.threadId } : {}) },
      });
    else if (href.kind === "file") router.push({ pathname: "/file/[id]", params: { id: href.id } });
    else router.push(`/approval/${href.id}`);
  };
  const today: ProfileToday[] = todayRows(work, did, now).map((r) =>
    r.kind === "work"
      ? {
          key: r.key,
          icon: "clock",
          title: workTitle(t, r.work),
          sub: t("mobile.agentLite.inProgress"),
          onPress: () =>
            r.work.missionId
              ? router.push(`/mission/${r.work.missionId}`)
              : router.push({
                  pathname: "/chat/[channelId]",
                  params: { channelId: r.work.channelId, ...(r.work.threadId ? { thread: r.work.threadId } : {}) },
                }),
        }
      : {
          key: r.key,
          icon: r.did.waiting ? "wait" : r.did.icon === "x" ? "x" : "checkc",
          title: t(`mobile.intentAgents.did.${r.did.title.key}`, r.did.title.values),
          sub: r.did.waiting
            ? t("mobile.agentLite.waitsYou")
            : t("mobile.agentLite.doneAt", { time: when.time(r.did.at) }),
          waiting: r.did.waiting,
          ...(r.did.href ? { onPress: () => openDid(r.did.href) } : {}),
        },
  );

  // Ligar: the call in its conversation (the conversation's own phone, `CallButton`), once live voice is on.
  const call = () => {
    if (!calls) return;
    if (voice.data && voice.data.state !== "ok") {
      Alert.alert(t("liveVoice.call.needsKeyTitle", { name }), t("liveVoice.call.keyWhere"));
      return;
    }
    void api.dms
      .open(orgId, { agentId: id })
      .then(({ channelId }) => calls.callAgent(id, channelId, name))
      .catch(failed);
  };

  // Ligar (docs/adr/doug-0057-redesign-vidro-celular.md): live voice with this agent, or a phone call, which always goes through
  // Doug (the right hand's `phone_call`, docs/adr/doug-0035-phone-calls.md), whatever profile it is asked from.
  const dougId = rightHandOf(dir.agents)?.id ?? null;
  const chooseCall = () => {
    if (!dougId) {
      call();
      return;
    }
    showActionSheet(t("mobile.vidro.places.callTitle", { name }), [
      { label: t("mobile.vidro.places.callVoice"), onPress: call },
      {
        label: t("mobile.vidro.places.callPhone"),
        onPress: () => router.push({ pathname: "/phone-call" as never, params: { mode: "me", agentId: dougId } }),
      },
    ]);
  };

  const known = memory.data?.length;
  const perms = permissionsSummary(access.data);
  const enabledSkills = enabledSkillsCount(skills.data);
  const routinesCount = agentRoutinesCount(routines.data, id);
  const modelSub = agent
    ? aiValue(
        t,
        exactAi(agent, {
          t,
          ...(models ? { models } : {}),
          ...(aiStatus ? { status: aiStatus } : {}),
          effort: brainSetting?.effort ?? null,
        }),
      )
    : "";

  const menu: ProfileMenuSection[] | undefined =
    details && agent
      ? [
          {
            key: "brain",
            label: t("mobile.vidro.places.brainSection"),
            rows: [
              {
                key: "model",
                icon: "cpu",
                label: t("agentPage.fields.model"),
                ...(modelSub ? { sub: modelSub } : {}),
                ...(rightHand || picksAi
                  ? { onPress: () => (rightHand ? openRightHandSettings() : openChangeAi(id)) }
                  : {}),
              },
            ],
          },
          {
            key: "knows",
            label: t("mobile.vidro.places.knowsSection"),
            rows: [
              // A Doug team agent's instructions are protected (doug-0063): the profile says whose they are, or that
              // they are away, in a row of this menu, which it draws in simple mode and with every option alike.
              ...(houseRow
                ? [
                    {
                      key: "instructions",
                      icon: "doc" as const,
                      label: t("lab.agent.instructions"),
                      sub: houseRow,
                      ...(manages && !rightHand ? { onPress: () => openAgentInstructions(id) } : {}),
                    },
                  ]
                : []),
              {
                key: "memories",
                icon: "book",
                label: t("mobile.vidro.places.memories"),
                ...(known !== undefined && known > 0 ? { value: String(known) } : {}),
                onPress: () => router.push(`/memory?agent=${id}`),
              },
              {
                key: "skills",
                icon: "puzzle",
                label: t("agentPage.fields.skills"),
                ...(enabledSkills > 0 ? { value: String(enabledSkills) } : {}),
                onPress: () => openAgentSkills(id),
              },
              {
                key: "files",
                icon: "drive",
                label: t("agentPage.tabs.files"),
                onPress: () => router.push({ pathname: "/drive", params: { agent: id } }),
              },
            ],
          },
          {
            key: "does",
            label: t("mobile.vidro.places.doesSection"),
            rows: [
              {
                key: "routines",
                icon: "calendar",
                label: t("routines.title"),
                ...(routinesCount > 0 ? { value: String(routinesCount) } : {}),
                onPress: () => router.push({ pathname: "/routines", params: { agent: id } }),
              },
              {
                key: "usage",
                icon: "gauge",
                label: t("agentPage.tabs.usage"),
                ...(share !== null ? { value: formatPercent(i18n.language, share) } : {}),
                onPress: () => openAgentUsage(id),
              },
              ...(mailRow.shown
                ? [
                    {
                      key: "mail",
                      icon: "mail" as const,
                      label: t("agentPage.ficha.mail"),
                      sub: mailRow.address ?? t("mail.inbox.noAddress"),
                      ...(mailRow.unread > 0 ? { value: String(mailRow.unread) } : {}),
                      onPress: () => openAgentMail(id),
                    },
                  ]
                : []),
            ],
          },
          {
            key: "rules",
            label: t("mobile.vidro.places.rulesSection"),
            rows: [
              {
                key: "permissions",
                icon: "shield",
                label: t("mobile.vidro.places.permissions"),
                ...(perms.total > 0 ? { value: String(perms.total) } : {}),
                onPress: () => openAgentPermissions(id),
              },
              {
                key: "advanced",
                icon: "sliders",
                label: t("agentPage.tabs.advanced"),
                onPress: () => (rightHand ? openRightHandSettings() : openAgentSettings(id)),
              },
            ],
          },
          ...(!rightHand && managesAgent(agent)
            ? [
                {
                  key: "danger",
                  rows: [
                    {
                      key: "delete",
                      icon: "trash" as const,
                      label: t("mobile.vidro.places.deleteAgent"),
                      danger: true,
                      disabled: removing,
                      onPress: chooseRemove,
                    },
                  ],
                },
              ]
            : []),
        ]
      : undefined;

  const thinks =
    agent?.brain && agent.brain.kind !== "model" ? brainLine(t, agent.brain, "", { agents: dir.agents }) : null;
  const simple: ProfileSimple | undefined =
    simpleMode && agent
      ? {
          does: {
            text: agent.instructions ?? "",
            // A Doug team agent's own instructions are protected, never unwritten (doug-0063).
            empty: houseRow ?? t("agent.noInstructions", agentGrammar(name)),
            // The right hand's instructions are the product's.
            ...(manages && !rightHand ? { onEdit: () => openAgentInstructions(id) } : {}),
          },
          uses:
            details && access.data
              ? {
                  apps: canUse(access.data)
                    .filter((u) => u.app)
                    .map((u) => u.label),
                  empty: t("agentPage.overview.noConnectors"),
                  // Who may connect apps: the gallery, the same one-tap way as an agent's Connect card
                  // (docs/adr/doug-0039-connect-and-continue.md); an admin who may not: its access.
                  ...(can(org, "manage_connectors")
                    ? { onConnect: () => router.push("/connectors") }
                    : manages
                      ? { onConnect: () => openAgentAccess(id) }
                      : {}),
                }
              : null,
          ai: {
            line: exactAiLine(
              t,
              exactAi(agent, {
                t,
                ...(models ? { models } : {}),
                ...(aiStatus ? { status: aiStatus } : {}),
                effort: brainSetting?.effort ?? null,
              }),
            ),
            mark: thinks?.mark ?? agent.brain?.maker ?? null,
            ...(picksAi ? { onChange: () => openChangeAi(id) } : {}),
          },
          spend: details ? simpleSpend() : null,
        }
      : undefined;
  function simpleSpend(): ProfileSimple["spend"] {
    const text = spendWords(t, i18n.language, {
      plan: shown.plan && planNow ? { account: shown.plan.account, line: planNow.line } : null,
      budget: shown.budget,
      spend,
      usesDefault: detail.data?.monthlyBudgetUsd === null,
      admin: manages,
    });
    if (text === null && share === null) return null;
    return {
      percent: share,
      text: text ?? formatPercent(i18n.language, share ?? 0),
      onPress: () => openAgentUsage(id),
    };
  }

  const presence = status?.presence;
  const liveState = useAgentLiveBotState(id);
  const runState =
    liveState === "pensando" || liveState === "trabalhando" || liveState === "pedindo" ? liveState : null;
  const profileEstado = resolveBotState({
    runState,
    finished: liveState === "terminou",
    mode: work.length > 0 ? "run" : "idle",
    presence,
  });
  // The face just under the bar's back button, as in the mockup.
  const top = insets.top + 40;
  const talkable = details || !ownerId;
  const canEditLook = Boolean(meId && agent?.ownerUserId === meId) || managesAgent(agent) || editsAgent(agent);
  const menuActions = [
    ...(canEditLook
      ? [{ label: t("agentPage.settings.identity"), icon: "pen" as const, onPress: () => openAgentLook(id) }]
      : []),
    { label: t("mobile.agentLite.settings"), icon: "sliders" as const, onPress: () => openAgentSettings(id) },
    ...(doug
      ? [
          {
            label: t("mobile.agentLite.askDoug", { name: dougName }),
            icon: "chat" as const,
            onPress: () => askDoug(t("mobile.agentLite.askDougAbout", { name })),
          },
        ]
      : []),
    ...(managesAgent(agent)
      ? [
          {
            label: t("mobile.vidro.places.deleteAgent"),
            icon: "trash" as const,
            destructive: true,
            onPress: chooseRemove,
          },
        ]
      : []),
  ];
  return (
    <>
      <PushedHeader
        plate
        solid={false}
        {...(details && !rightHand && !simpleMode
          ? {
              right: (
                <IconButton
                  icon="more"
                  label={t("mobile.agentLite.menu")}
                  onPress={() => showActionSheet(name, menuActions)}
                />
              ),
            }
          : {})}
      />
      <ProfileView
        face={{ look, mode: work.length > 0 ? "run" : "idle", estado: profileEstado }}
        top={top}
        name={name}
        what={role}
        state={
          // "Disponível" says nothing the face doesn't: the line shows only while it works, waits or can't.
          status && presence !== "online"
            ? {
                text: status.line,
                tone: presence === "working" ? "working" : presence === "waiting" ? "waiting" : "idle",
              }
            : null
        }
        actions={[
          {
            key: "call",
            icon: "handset",
            label: t("mobile.agentLite.call"),
            onPress: chooseCall,
            disabled: !calls || !talkable || agent?.canTalk === false,
          },
          {
            key: "tasks",
            icon: "checkc",
            label: t("mobile.agentLite.tasks"),
            onPress: () => router.push(agentTasksHref(id, null)),
          },
          {
            key: "settings",
            icon: "sun",
            label: t("mobile.agentLite.settings"),
            onPress: () => (rightHand ? openRightHandSettings() : openAgentSettings(id)),
          },
        ]}
        uses={details && access.data ? canUse(access.data).map((u) => u.label) : null}
        month={
          details && share !== null
            ? { percent: share, text: formatPercent(i18n.language, share), onPress: () => openAgentUsage(id) }
            : null
        }
        reportsTo={
          rightHand || !teamAgent
            ? null
            : boss
              ? { look: bossAgent ? agentLook(bossAgent) : look, name: boss.name }
              : { none: t("team.reportsTo.none") }
        }
        {...(simple ? { simple } : {})}
        doug={rightHand}
        {...(menu ? { menu } : {})}
        today={today}
        todayEmpty={t(`mobile.agentLite.todayEmpty${genderOf(name)}`, { name })}
        talk={
          talkable
            ? {
                label: t("mobile.agentLite.talk"),
                disabled: !listsAgent(org, agent),
                onPress: () => void openDm({ agentId: id }),
              }
            : ownerId
              ? { label: t("profile.askAccess"), onPress: () => void openDm({ userId: ownerId }) }
              : null
        }
        note={
          <>
            {noAi ? (
              <View style={styles.note}>
                <Button
                  variant="secondary"
                  wide
                  label={t("noAi.agent", agentGrammar(name))}
                  onPress={() => openConnectAi({ agentId: id, plan: agentPlan(agent) ?? undefined })}
                />
              </View>
            ) : null}
            {agent?.canTalk === false ? (
              <Text variant="small" tone="muted" style={styles.noteText}>
                {details ? t("mobile.agent.cantTalk") : t("profile.detailsHidden", agentGrammar(name))}
              </Text>
            ) : null}
            {agent ? <LetMeTalkButton agent={agent} /> : null}
            <HouseAwayNote house={agent?.houseInstructions} />
          </>
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  note: { alignSelf: "stretch", marginTop: 12 },
  noteText: { textAlign: "center", marginTop: 12 },
});
