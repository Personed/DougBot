import {
  CardVia,
  type Message,
  useAgents,
  useAllInvitations,
  useCalendarProposal,
  useCatalog,
  useChannels,
  useConnections,
  useCustomServers,
  useMembers,
  useSkillAction,
  useSkills,
} from "@talos/client";
import {
  actionCardOf,
  connectAppDone,
  connectAppState,
  installSkillDone,
  inviteDone,
  skillUpdateState,
} from "@talos/client/lib/action-cards";
import { APP_PAGES, appPagePath } from "@talos/client/lib/app-pages";
import { slotText } from "@talos/client/lib/calendar";
import { connectedItems } from "@talos/client/lib/connected";
import { errorText } from "@talos/client/lib/errors";
import { joinNames } from "@talos/client/lib/format";
import { hostOf } from "@talos/client/lib/import/shared";
import { can } from "@talos/client/lib/permissions";
import { connectorName } from "@talos/client/lib/scopes";
import { calmChat, simpleScreens } from "@talos/client/lib/simple-mode";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { webPathOpensHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import { Button, EventPillAction, EventPillText, Text, useTheme, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { AskDone, AskWaiting } from "../chat/asks";
import { calmCardSurface } from "../chat/bubble-glass";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { openWebPath } from "../links/open-web";
import { openedFromCard } from "../settings/install-from-card";
import { useDirectory, useMeId } from "../shared/hooks";
import { PersonLimitNote } from "../usage/people";
import { OfferApprovals } from "./OfferApprovals";
import { OfferPeople } from "./OfferPeople";
import { OfferShell } from "./OfferShell";
import { SignDocument } from "./SignDocument";

/**
 * The web's cards to connect an app or an MCP server (`offer_connect_app`) and to invite people (`offer_invites`) in
 * place of their text, as waiting pills: the tinted action opens the app's own screen, filled in (Conectores at the
 * service or at connecting by address with the address typed in; Convidar pessoas with the addresses), the agent's why
 * and the address under the pill. Done from live data, a decided request's pill.
 * The right hand's approvals, people and "Abrir" cards (ADR 0137 §4) open the matching screen here (an approval, the
 * members), or the page on the website where the phone has none.
 */
export function OfferCard({ message: m }: { message: Message }) {
  const card = actionCardOf(m.meta);
  if (m.author.type !== "agent" || !card) return null;
  if (card.kind === "connect_app") return <ConnectApp card={card} />;
  if (card.kind === "sign_document") return <SignDocument message={m} card={card} />;
  if (card.kind === "invite_people") return <Invite card={card} />;
  if (card.kind === "install_skill") return <InstallSkill card={card} agentId={m.author.id} postedAt={m.createdAt} />;
  if (card.kind === "update_skills") return <UpdateSkills card={card} postedAt={m.createdAt} />;
  if (card.kind === "approvals")
    return (
      <CardVia messageId={m.id}>
        <OfferApprovals card={card} />
      </CardVia>
    );
  if (card.kind === "member_changes") return <OfferPeople card={card} message={m} />;
  if (card.kind === "open_page") return <OpenScreen card={card} />;
  if (card.kind === "person_limit") return <PersonLimitNote card={card} />;
  if (card.kind === "calendar_proposal") return <CalendarProposalOffer message={m} card={card} />;
  return null;
}

type Card = NonNullable<ReturnType<typeof actionCardOf>>;

function ConnectApp({ card }: { card: Extract<Card, { kind: "connect_app" }> }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const catalog = useCatalog();
  const connections = useConnections(orgId);
  const servers = useCustomServers(orgId);
  const members = useMembers(orgId);
  const defs = catalog.data?.connectors ?? [];
  const def = defs.find((d) => d.id === card.connector);
  const name = def ? connectorName(t, def) : card.url ? hostOf(card.url) : "";
  // No app name (a server added by its address alone): simple screens say "Conectar um app", never "servidor MCP"
  // (docs/adr/doug-0046-conversation-without-technique.md).
  const title = name
    ? t("actionCard.connect_app.title", { name })
    : t(!org || simpleScreens(org) ? "apps.connect" : "actionCard.connect_app.mcp");
  // An agent's request (`request_connection`, docs/adr/doug-0039): it goes on by itself once connected.
  const state = connectAppState(
    card,
    connectAppDone(card, connectedItems(connections.data ?? [], servers.data ?? [], defs)),
  );
  const asked = (card.request?.askedUserIds ?? []).flatMap(
    (id) => (members.data ?? []).find((m) => m.userId === id)?.name ?? [],
  );
  const done =
    state === "continuing"
      ? `${t("actionCard.connect_app.continuing")}: ${title}`
      : state === "connected"
        ? `${t("actionCard.connected")}: ${title}`
        : state === "expired"
          ? t("actionCard.connect_app.expired", { name: name || title })
          : null;
  const query = def ? `connect=${encodeURIComponent(def.id)}` : `mcp=${encodeURIComponent(card.url ?? "")}`;
  const may = can(org, "manage_connectors");
  const open = () => router.push(`/connectors?${query}` as never);
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): the app's tile, its name,
  // "Conector" and one full-width button, as on the web. No address, no MCP.
  if (!org || calmChat(org)) {
    const connected = state === "connected" || state === "continuing";
    const note =
      state === "expired"
        ? t("actionCard.connect_app.expired", { name: name || title })
        : !connected && !may
          ? asked.length > 0
            ? t("actionCard.connect_app.asked", { names: joinNames(asked, t) })
            : t("actionCard.connect_app.adminOnly")
          : null;
    return (
      <ConnectCard
        def={def ?? null}
        name={name || t("apps.connect")}
        note={note}
        button={
          connected
            ? { label: t("actionCard.connected"), disabled: true }
            : may
              ? { label: t("actionCard.connect"), onPress: open }
              : null
        }
      />
    );
  }
  return (
    <OfferShell
      icon="globe"
      title={title}
      why={card.why}
      detail={card.url}
      done={done}
      ended={state === "expired"}
      action={may ? t("actionCard.connect") : null}
      onAction={open}
      blocked={
        asked.length > 0
          ? t("actionCard.connect_app.asked", { names: joinNames(asked, t) })
          : t("actionCard.connect_app.adminOnly")
      }
    />
  );
}

/** Calm chat's connector card: the app's 44-point tile, its name over "Conector", a note when needed, one wide button. */
function ConnectCard({
  def,
  name,
  note,
  button,
}: {
  def: Parameters<typeof ConnectorIcon>[0]["def"];
  name: string;
  note: string | null;
  button: { label: string; disabled?: boolean; onPress?: () => void } | null;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const card = calmCardSurface(scheme);
  return (
    <View
      style={[styles.connect, { backgroundColor: card.cardBg }, card.cardRim]}
      accessibilityLabel={t("actionCard.connect_app.title", { name })}
    >
      <View style={styles.connectHead}>
        <ConnectorIcon def={def} label={name} size={44} />
        <View style={styles.connectWords}>
          <Text variant="body" tone="ink" style={styles.connectName}>
            {name}
          </Text>
          <Text variant="footnote" tone="muted">
            {t("actionCard.connect_app.connector")}
          </Text>
        </View>
      </View>
      {note ? (
        <Text variant="footnote" tone="muted">
          {note}
        </Text>
      ) : null}
      {button ? (
        <Button
          variant="secondary"
          wide
          label={button.label}
          disabled={button.disabled ?? false}
          onPress={button.onPress ?? (() => {})}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 16 inside, the corner the pill button's 20 plus that 16 (concentric), a hairline rim, every corner alike.
  connect: {
    alignSelf: "stretch",
    maxWidth: 360,
    gap: 12,
    padding: 16,
    borderRadius: 36,
    borderWidth: 1,
    borderCurve: "continuous",
  },
  connectHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  connectWords: { flex: 1, minWidth: 0 },
  connectName: { fontWeight: "600" },
});

function Invite({ card }: { card: Extract<Card, { kind: "invite_people" }> }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const may = can(org, "invite_people");
  const invitations = useAllInvitations(orgId, may);
  const members = useMembers(orgId);
  const known = [
    ...(invitations.data ?? []).filter((i) => i.status === "pending").map((i) => i.email),
    ...(members.data ?? []).map((p) => p.email),
  ];
  const emails = card.emails.join(", ");
  return (
    <OfferShell
      icon="person"
      title={t("actionCard.invite.title", { count: card.emails.length })}
      why={card.why}
      detail={emails}
      done={inviteDone(card, known) ? `${t("actionCard.invite.done")}: ${emails}` : null}
      action={may ? t("actionCard.invite.open") : null}
      onAction={() => router.push(`/invite-people?emails=${encodeURIComponent(card.emails.join(","))}` as never)}
      blocked={t("actionCard.invite.adminOnly")}
    />
  );
}

/**
 * Its screen's check row turns what installs on for the agent that posted the card (`agentId`), as on the web. Anyone
 * opens it: who doesn't manage agents installs it as their own personal skill. A file attached in the conversation (a
 * .zip or a SKILL.md) installs from the card itself, on for that agent, with no screen to fill.
 */
function InstallSkill({
  card,
  agentId,
  postedAt,
}: {
  card: Extract<Card, { kind: "install_skill" }>;
  agentId: string | null;
  postedAt: string;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const skills = useSkills(orgId);
  if (card.file) return <InstallSkillFile card={card} file={card.file} agentId={agentId} postedAt={postedAt} />;
  return (
    <OfferShell
      icon="brain"
      title={t("actionCard.install_skill.title")}
      why={card.why}
      detail={card.url}
      done={installSkillDone(card, skills.data ?? []) ? `${t("actionCard.install_skill.done")}: ${card.url}` : null}
      action={t("actionCard.install_skill.open")}
      onAction={() => {
        if (!card.url) return;
        if (agentId) openedFromCard({ url: card.url, agentId });
        router.push(
          `/settings/skills/new?url=${encodeURIComponent(card.url)}${agentId ? `&agent=${encodeURIComponent(agentId)}` : ""}` as never,
        );
      }}
      blocked=""
    />
  );
}

function InstallSkillFile({
  card,
  file,
  agentId,
  postedAt,
}: {
  card: Extract<Card, { kind: "install_skill" }>;
  file: NonNullable<Extract<Card, { kind: "install_skill" }>["file"]>;
  agentId: string | null;
  postedAt: string;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const skills = useSkills(orgId);
  const action = useSkillAction(orgId);
  const toast = useToast();
  const personal = !org || !can(org, "manage_agents");
  const done = installSkillDone(card, skills.data ?? [], postedAt);
  return (
    <OfferShell
      icon="brain"
      title={t("actionCard.install_skill.title")}
      why={card.why}
      detail={file.fileName}
      done={done ? `${t("actionCard.install_skill.done")}: ${file.name}` : null}
      action={action.isPending ? null : t("actionCard.install_skill.open")}
      onAction={() =>
        action.mutate(
          {
            type: "import",
            input: {
              artifactId: file.artifactId,
              ...(agentId ? { forAgentId: agentId } : {}),
              ...(personal ? { personal } : {}),
            },
          },
          {
            onSuccess: () => toast({ title: t("skills.installed", { name: file.name }), icon: "check" }),
            onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
          },
        )
      }
      blocked=""
    />
  );
}

/** The web's update card: the skills by name, Revisar opening the first one not done (its waiting update first). */
function UpdateSkills({ card, postedAt }: { card: Extract<Card, { kind: "update_skills" }>; postedAt: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const skills = useSkills(orgId, true);
  const rows = card.skillIds.map((id) => {
    const skill = skills.data?.find((s) => s.id === id);
    return { id, name: skill?.name ?? "", state: skillUpdateState(skill, postedAt) };
  });
  const next = rows.find((r) => r.state === "waiting") ?? rows.find((r) => r.state === "open");
  const names = rows
    .map((r) => r.name)
    .filter(Boolean)
    .join(", ");
  return (
    <OfferShell
      icon="brain"
      title={t("actionCard.update_skills.title", { count: rows.length })}
      why={card.why}
      detail={names}
      done={skills.data && !next ? `${t("actionCard.update_skills.done")}: ${names}` : null}
      action={can(org, "manage_agents") ? t("actionCard.update_skills.review") : null}
      onAction={() => router.push(`/settings/skills/${next?.id ?? ""}` as never)}
      blocked={t("actionCard.update_skills.adminOnly")}
    />
  );
}

function OpenScreen({ card }: { card: Extract<Card, { kind: "open_page" }> }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const agents = useAgents(orgId);
  const channels = useChannels(orgId);
  const page = APP_PAGES[card.page];
  const title =
    card.page === "agent"
      ? (agents.data?.find((a) => a.id === card.agentId)?.name ?? "")
      : card.page === "channel"
        ? `#${channels.data?.find((c) => c.id === card.channelId)?.name ?? ""}`
        : t(page.label as never);
  const here = appPagePath(page.phone, card);
  // Every in-app page has a native `phone` route; only external `billing` has `phone: null`, which `webPathOpensHere`
  // keeps closed on iOS (`store-rules.ts`) and opens in the browser on Android.
  const rawWeb = appPagePath(page.web, card);
  const webPath = rawWeb ? `/org/${orgId}${rawWeb}` : null;
  const web = webPath && webPathOpensHere(webPath) ? webPath : null;
  const allowed = !page.may || can(org, page.may);
  return (
    <OfferShell
      icon="out"
      title={title}
      why={card.why}
      done={null}
      action={allowed && (here || web) ? t(here ? "rightHand.open.open" : "rightHand.open.web") : null}
      onAction={() => (here ? router.push(here as never) : web ? openWebPath(web) : undefined)}
      blocked={allowed ? "" : t("rightHand.open.notAllowed")}
    />
  );
}

/**
 * An agent's event proposal, as the web's card: who asked (or who configures the workspace) confirms it here, which
 * creates the event and invites the people, or asks for another time; anyone else reads who confirms it.
 */
function CalendarProposalOffer({
  message,
  card,
}: {
  message: Message;
  card: Extract<Card, { kind: "calendar_proposal" }>;
}) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const toast = useToast();
  const decide = useCalendarProposal(orgId, { channelId: message.channelId, messageId: message.id });
  const p = card.proposal;
  if (p.status !== "pending") {
    const how = t(p.status === "confirmed" ? "calendar.confirmed" : "calendar.proposalDismissed");
    return (
      <View>
        <AskDone done={p.status === "confirmed"} words={`${p.title} · ${how}`} />
      </View>
    );
  }
  const mine = p.requesterUserId === meId || can(org, "configure");
  const run = (decision: "confirm" | "dismiss") =>
    decide.mutate(
      { proposal: p, decision },
      { onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }) },
    );
  const requester = p.requesterUserId ? dir.nameOf({ type: "person", id: p.requesterUserId }) : "";
  return (
    <AskWaiting
      forMe={mine}
      mark="clock"
      words={p.title}
      actions={
        mine ? (
          <>
            <EventPillAction
              primary
              label={t("calendar.confirm")}
              disabled={decide.isPending}
              onPress={() => run("confirm")}
            />
            <EventPillAction
              label={t("calendar.otherTime")}
              disabled={decide.isPending}
              onPress={() => run("dismiss")}
            />
          </>
        ) : null
      }
      below={
        <EventPillText>
          <Text variant="footnote">
            {t("calendar.proposalDetail", {
              when: slotText(i18n.language, p.start, p.end),
              people: joinNames(
                p.participants.map((a) => dir.nameOf(a)),
                t,
              ),
            })}
          </Text>
          {p.note ? (
            <Text variant="footnote" tone="muted">
              {p.note}
            </Text>
          ) : null}
          {!mine && requester ? (
            <Text variant="footnote" tone="muted">
              {t("calendar.proposalWaits", { name: requester })}
            </Text>
          ) : null}
        </EventPillText>
      }
    />
  );
}
