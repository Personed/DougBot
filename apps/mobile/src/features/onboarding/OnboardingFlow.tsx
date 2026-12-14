import {
  addDm,
  keys,
  meQuery,
  useAiStatus,
  useApi,
  useApplyTeamTemplate,
  useAuthConfig,
  useDougTemplate,
  useDougUnavailable,
  useInviteMany,
  useTeamTemplates,
} from "@talos/client";
import { billingEnabled } from "@talos/client/lib/billing";
import { errorCode } from "@talos/client/lib/errors";
import { settingUp } from "@talos/client/lib/guards";
import { sendingNews } from "@talos/client/lib/join-requests";
import { teamThinks } from "@talos/client/lib/no-ai";
import { type CompanyAnswers, companyContext, companyOf, railState, stepIndex } from "@talos/client/lib/onboarding";
import { can } from "@talos/client/lib/permissions";
import { finishOnboarding, isRightHand, RIGHT_HAND_DEFAULT } from "@talos/client/lib/right-hand";
import {
  aboutContext,
  dougLeadHere,
  dougPickHandles,
  dougPickList,
  teamFailureText,
} from "@talos/client/lib/team-plan";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { signOut } from "@/features/account";
import { agentLook } from "@/features/shared/logic";
import { authClient } from "@/lib/auth";
import { paysHere } from "@/lib/store";
import { useOrgGate } from "@/providers/org";
import { Button, Chip, LineIcon, Locked, OptionTile, Text, useTheme } from "@/ui";
import { AuthField } from "@/ui/auth/AuthField";
import { AuthLink } from "@/ui/auth/AuthLink";
import { AuthScaffold, CENTER } from "@/ui/auth/AuthScaffold";
import { router } from "@/ui/navigation";
import { SkeletonList } from "@/ui/Skeleton";
import { ToastHost, useToast } from "@/ui/Toast";
import { confirmationSentTo, forgetConfirmationSent } from "../auth/confirmation";
import { InviteCrew } from "../auth/invite-parts";
import { chatHref } from "../links/logic";
import { DeleteAccountScreen } from "../me/DeleteAccountScreen";
import { chooseAction } from "../settings/parts";
import { usePersonPhoto } from "../shared/photo";
import { TextArea } from "../shared/TextArea";
import { DougUnavailable } from "./DougUnavailable";
import {
  type FirstRunScreen,
  firstRunChoices,
  firstRunScreen,
  orgNameFromEmail,
  PURPOSES,
  phoneTimezone,
  stepFailedText,
  typedEmails,
  workspaceAnswer,
} from "./logic";
import { PurposeScene } from "./PurposeScene";
import { CompanyFields, PlanStep } from "./steps";

/** On the AI screen, its status is read this often: a plan connected in the browser moves it on. */
const AI_POLL_MS = 10_000;
/** The ready-made teams shown before "Ver todos os times". */
const FIRST_TEAMS = 6;

/**
 * The first run on the phone (docs/adr/doug-0042-onboarding-curto.md, addendum 2026-11-26; the phone's in
 * docs/adr/doug-0070-native-chrome.md), the web's on the sign-in's own screen, one question a screen under the team:
 *
 * 1. **Pessoal or Profissional**, two cards, one tap (ADR 0159's `mode`). Pessoal makes the workspace at once.
 * 2. **Sua empresa** (Profissional only): its name, what it does and its site or Instagram, saved as the context.
 * 3. **Escolha um time pronto**, optional: the Doug team whole (a company's) and the gallery, the business's first
 *    ("Recomendado"); one tap makes it, "Pular" leaves the Doug alone.
 * 4. **The plan**, only where the workspace waits for one (TALOS Cloud).
 * 5. **Conecte seu plano.**: "Conectar" opens the workspace on connecting an AI; "Conectar depois" goes on. A workspace
 *    whose agents already think never sees it.
 * 6. **Quem trabalha com você?** (Profissional only), optional.
 *
 * Then it opens in the conversation with the Doug, for everyone, where its first task waits. Each screen is read from
 * the workspace's data and the furthest stored step (`railState` with its funnel), so a workspace left anywhere, here or
 * on the web, resumes there. Nothing destructive lives here: leaving the account is a quiet line. `onLeave`: opened over
 * a workspace being deleted, or from Adicionar workspace (ADR 0154), its first screen goes back there; `another`: the
 * name of the workspace the person is still in meanwhile.
 */
export function OnboardingFlow({ onLeave, another }: { onLeave?: () => void; another?: string | null } = {}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const gate = useOrgGate();
  const me = useQuery({ ...meQuery(api), refetchOnWindowFocus: "always" });
  const authConfig = useAuthConfig().data;
  const { colors: c } = useTheme();
  const [created, setCreated] = useState<{ orgId: string; generalChannelId: string } | null>(null);
  // Profissional tapped before the workspace exists: the company's screen, which makes it.
  const [pro, setPro] = useState(false);
  const [name, setName] = useState("");
  const [suggested, setSuggested] = useState<string | null>(null);
  const [companyTyped, setCompany] = useState<CompanyAnswers | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allTeams, setAllTeams] = useState(false);
  const [emails, setEmails] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);
  // The first question's cards, side by side.
  const [cardsWidth, setCardsWidth] = useState(0);
  const cardWidth = cardsWidth > 0 ? (cardsWidth - CARD_GAP) / 2 : 0;

  const unfinished = me.data?.organizations.find(settingUp);
  const target =
    created ??
    (unfinished?.onboarding
      ? { orgId: unfinished.id, generalChannelId: unfinished.onboarding.generalChannelId }
      : null);
  const orgId = target?.orgId ?? null;
  const mine = me.data?.organizations.find((o) => o.id === orgId);
  const settings = useQuery({
    queryKey: keys.settings(orgId ?? ""),
    queryFn: () => api.orgs.settings(orgId ?? ""),
    enabled: orgId !== null,
    refetchOnWindowFocus: "always",
  });
  const agents = useQuery({
    queryKey: keys.agents(orgId ?? ""),
    queryFn: () => api.agents.list(orgId ?? ""),
    enabled: orgId !== null,
    refetchOnWindowFocus: "always",
  });
  const lodi = agents.data?.find(isRightHand);
  const team = (agents.data ?? []).filter((a) => !isRightHand(a));
  const context = settings.data?.context?.trim() ?? "";
  const personal = isPersonal(mine);
  const company = companyTyped ?? companyOf(t, context);
  const orgName = name.trim();
  const passed = mine?.onboarding?.step;

  // Whether the Doug and its team think: the AI screen's answer.
  const ids = lodi ? [lodi.id, ...team.map((a) => a.id)] : [];
  const [polling, setPolling] = useState(false);
  const status = useAiStatus(orgId ?? "", orgId !== null && lodi !== undefined, polling ? AI_POLL_MS : false);
  const thinks = status.isStale && status.isFetching ? undefined : teamThinks(ids, status.data);
  const rail = railState({
    orgId,
    standing: mine?.standing,
    billing: billingEnabled(authConfig),
    context,
    team: team.length,
    picked: null,
    personal,
    funnel: { thinks, passed },
  });
  const screen = firstRunScreen(rail.at, orgId !== null, pro);
  useEffect(() => setPolling(screen === "ai"), [screen]);
  // The AI decides between its screen and opening: until it is read, the screen waits.
  const deciding =
    lodi !== undefined && thinks === undefined && !status.isError && (screen === "ai" || screen === "open");
  const known =
    orgId === null || (settings.data !== undefined && agents.data !== undefined && mine !== undefined && !deciding);

  const onTemplates = orgId !== null && screen === "template";
  const gallery = useTeamTemplates(orgId ?? "", i18n.language, onTemplates);
  const doug = useDougTemplate(orgId ?? "", i18n.language, onTemplates && !personal);
  // A server that should offer the whole team and can't for now says why, over the teams it has.
  const dougAway = useDougUnavailable(orgId ?? "", i18n.language, onTemplates && !personal);
  const choices = firstRunChoices(personal ? null : (doug.data ?? null), gallery.data ?? [], company.business);
  const apply = useApplyTeamTemplate(orgId ?? "");
  // A company's Doug team comes agent by agent (docs/adr/doug-0051-team-by-business.md, addendum 2026-12-06): the
  // business's checked first, who is left out waits in the Marketplace's highlight.
  const pickList = !personal && doug.data?.members.length ? dougPickList(doug.data, company.business) : null;
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const checked = picked ?? new Set(pickList?.checked ?? []);
  const freeHandles = pickList?.members.filter((m) => !dougLeadHere(pickList, m.handle)).map((m) => m.handle) ?? [];
  const checkedCount = pickList ? dougPickHandles(pickList, checked).length - pickList.rightHand.length : 0;
  const allChecked = freeHandles.length > 0 && freeHandles.every((h) => checked.has(h));
  const toggle = (h: string) => {
    const next = new Set(checked);
    if (next.has(h)) next.delete(h);
    else next.add(h);
    setPicked(next);
  };
  const invite = useInviteMany(orgId ?? "");
  const toast = useToast();

  const email = me.data?.user.email ?? "";
  const youName = me.data?.user.name || email;
  const photo = usePersonPhoto(me.data?.user.image);
  useEffect(() => {
    if (another || orgId || name !== "" || suggested !== null || !email) return;
    const guess = orgNameFromEmail(email);
    setSuggested(guess ?? "");
    if (guess) setName(guess);
  }, [another, orgId, name, suggested, email]);
  const unconfirmed =
    email !== "" && confirmationSentTo() === email.toLowerCase() && me.data?.user.emailVerified !== true;

  const run = async (work: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(stepFailedText(t, e, i18n.language));
    } finally {
      setPending(false);
    }
  };

  /** A step kept as the furthest one: "agents" for no ready-made team, "ai" for connecting later. */
  const keep = (step: "agents" | "ai" | "team") =>
    run(async () => {
      if (!orgId) return;
      if (passed === undefined || stepIndex(passed) < stepIndex(step)) await api.orgs.saveOnboarding(orgId, { step });
      await qc.invalidateQueries({ queryKey: keys.me });
    });

  /** The workspace made by the first answer that needs one: Pessoal, or the company's Avançar. */
  const create = (mode: "personal" | "team") =>
    run(async () => {
      let id = orgId;
      const zone = phoneTimezone();
      if (!id) {
        const res = await api.orgs.create({
          ...workspaceAnswer(t, mode, orgName),
          ...(zone ? { timezone: zone, memberTimezone: zone } : {}),
        });
        id = res.organization.id;
        if (res.me) qc.setQueryData(keys.me, res.me);
        setCreated({ orgId: id, generalChannelId: res.generalChannelId });
      } else if (mode === "team") {
        await api.orgs.updateSettings(id, { name: orgName });
      }
      if (mode === "team") await api.orgs.updateSettings(id, { context: companyContext(t, company) });
      const made = id;
      await Promise.all([
        qc.prefetchQuery({ queryKey: keys.settings(made), queryFn: () => api.orgs.settings(made) }),
        qc.prefetchQuery({ queryKey: keys.agents(made), queryFn: () => api.agents.list(made) }),
      ]);
      await qc.invalidateQueries({ queryKey: keys.me });
    });

  /** Finished: the conversation with the Doug for everyone; `connect` then opens connecting an AI over it. */
  const open = (connect = false) =>
    run(async () => {
      if (!target) return;
      const { orgId: id, generalChannelId } = target;
      const done = await finishOnboarding(api, id);
      const dm = done.agentId ? await api.dms.open(id, { agentId: done.agentId }).catch(() => null) : null;
      forgetConfirmationSent();
      if (done.me) qc.setQueryData(keys.me, done.me);
      else await qc.invalidateQueries({ queryKey: keys.me });
      gate.choose(id);
      if (dm?.dm) addDm(qc, id, dm.dm);
      else if (dm) void qc.invalidateQueries({ queryKey: keys.dms(id) });
      router.push(chatHref(dm?.channelId ?? generalChannelId));
      if (connect) router.push("/connect-ai");
    });

  /** A ready-made team, or the Doug team's agents checked one by one (`handles`, added to what is here). */
  const pick = (id: string, handles?: string[]) => {
    if (!orgId || pending || apply.isPending) return;
    setError(null);
    apply.mutate(
      handles
        ? { templateId: id, locale: i18n.language, handles, add: true }
        : { templateId: id, locale: i18n.language, basic: choices.find((c) => c.id === id)?.basic },
      {
        onSuccess: (out) => {
          if (out.state !== "created")
            return setError(out.error ? teamFailureText(t, out.error, i18n.language) : t("teamPlan.templates.failed"));
          void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
          void qc.invalidateQueries({ queryKey: keys.me });
        },
        onError: (e) => {
          // Made meanwhile (another device): the team is there, so the step goes on.
          if (errorCode(e) === "doug_team.made") void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
          else setError(stepFailedText(t, e, i18n.language));
        },
      },
    );
  };

  const sendInvites = () =>
    run(async () => {
      if (!orgId) return;
      const list = typedEmails(emails);
      if (list.length > 0) {
        const results = await invite.mutateAsync({ emails: list });
        const { notSent } = sendingNews(
          t,
          results.filter((r) => r.status === "invited"),
        );
        if (notSent) toast({ title: notSent, icon: "x" });
      }
      await api.orgs.saveOnboarding(orgId, { step: "team" });
      await qc.invalidateQueries({ queryKey: keys.me });
    });

  // Everything answered (agents that think already, a step answered elsewhere): it opens.
  const opening = useRef(false);
  useEffect(() => {
    if (!known || screen !== "open" || opening.current) return;
    opening.current = true;
    void open();
  });

  const deleteModal = (
    <Modal
      visible={deletingAccount}
      animationType="slide"
      presentationStyle="pageSheet"
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={() => setDeletingAccount(false)}
    >
      {deletingAccount ? (
        <GestureHandlerRootView style={[styles.screen, { backgroundColor: c.bg }]}>
          <SafeAreaProvider>
            <ToastHost>
              <DeleteAccountScreen onClose={() => setDeletingAccount(false)} />
            </ToastHost>
          </SafeAreaProvider>
        </GestureHandlerRootView>
      ) : null}
    </Modal>
  );

  const loadFailed = settings.error ?? agents.error;
  if (!me.data || !known || screen === "open")
    return (
      <View style={[styles.screen, styles.wait, { backgroundColor: c.bg }]}>
        {error || loadFailed ? (
          <>
            <Text tone="muted" style={CENTER}>
              {error ?? stepFailedText(t, loadFailed, i18n.language)}
            </Text>
            <Button
              variant="secondary"
              size="sm"
              label={t("mobile.common.retry")}
              onPress={() => {
                opening.current = false;
                setError(null);
                if (settings.isError) void settings.refetch();
                if (agents.isError) void agents.refetch();
              }}
            />
          </>
        ) : screen === "open" ? (
          <Text tone="muted" style={CENTER}>
            {t("onboarding.first.opening")}
          </Text>
        ) : null}
        {deleteModal}
      </View>
    );

  // The screens after the first, as the web's dots: a company's, a personal workspace's fewer.
  const flow: FirstRunScreen[] = personal
    ? ["type", "template", ...(rail.steps.includes("plan") ? (["plan"] as const) : []), "ai"]
    : ["type", "company", "template", ...(rail.steps.includes("plan") ? (["plan"] as const) : []), "ai", "people"];
  const at = flow.indexOf(screen);
  const busy = pending || apply.isPending;
  const companyReady = orgName !== "" && aboutContext(t, company.business, company.line) !== "";
  const lodiLook = { ...agentLook(lodi ?? RIGHT_HAND_DEFAULT), id: lodi?.id ?? "right-hand" };
  // The team over the title once there is one, the Doug alone before.
  const crew = [
    { id: lodiLook.id, appearance: lodiLook, ...(busy ? { mode: "run" as const } : {}) },
    ...team.map((a) => ({ id: a.handle, appearance: a.appearance })),
  ];
  const onBack = busy
    ? undefined
    : screen === "company" && orgId === null
      ? () => setPro(false)
      : screen === "type"
        ? onLeave
        : undefined;
  const failedLine = error ? (
    <Text variant="small" tone="danger" accessibilityLiveRegion="polite" style={CENTER}>
      {error}
    </Text>
  ) : null;
  const title =
    screen === "type"
      ? another
        ? t("mobile.onb.anotherPurpose")
        : t("onboarding.first.title")
      : screen === "company"
        ? t("onboarding.first.companyTitle")
        : screen === "template"
          ? t(pickList ? "onboarding.first.pickTitle" : "onboarding.first.templateTitle")
          : screen === "plan"
            ? t("onboarding.flow.plan.title")
            : screen === "ai"
              ? t("onboarding.first.aiTitle")
              : t("onboarding.flow.people.title");
  const subtitle =
    screen === "type"
      ? another
        ? t("mobile.onb.anotherLead", { org: another })
        : t("onboarding.first.lead")
      : screen === "company"
        ? t("onboarding.first.companyLead")
        : screen === "template"
          ? pickList
            ? t("onboarding.first.pickLead")
            : personal
              ? t("onboarding.first.templateLeadPersonal")
              : t("onboarding.first.templateLead")
          : screen === "ai"
            ? t("onboarding.first.aiLead")
            : screen === "people"
              ? t("onboarding.flow.people.lead")
              : undefined;
  const shownChoices = allTeams ? choices : choices.slice(0, FIRST_TEAMS);

  return (
    <AuthScaffold
      sky="low"
      {...(at > 0 ? { progress: t("onboarding.flow.stepOf", { n: at + 1, total: flow.length }) } : {})}
      title={title}
      {...(subtitle ? { subtitle } : {})}
      stepKey={screen}
      scrollToFocus={screen === "company" || screen === "people"}
      toolbar={screen === "company"}
      {...(onBack ? { onBack } : {})}
      agent={lodiLook}
      agentMode={busy ? "run" : "idle"}
      hero={<InviteCrew agents={crew} />}
      overlay={deleteModal}
      // Nothing destroys on screen: one quiet "Sair", which offers Sair and, in red, Apagar conta (App Store
      // 5.1.1(v); opens as a modal over the first run).
      footer={
        busy ? null : (
          <AuthLink
            label={t("mobile.org.signOut")}
            onPress={() =>
              chooseAction(
                email,
                [
                  { label: t("mobile.org.signOut"), onPress: () => void signOut() },
                  {
                    label: t("deleteAccount.menu"),
                    destructive: true,
                    onPress: () => setDeletingAccount(true),
                  },
                ],
                t("mobile.common.cancel"),
              )
            }
          />
        )
      }
    >
      {screen === "type" ? (
        // Two cards, one tap: Pessoal makes the workspace now, Profissional asks for the company.
        <>
          <Locked when={busy} style={styles.gap}>
            <View style={styles.cards} onLayout={(e) => setCardsWidth(e.nativeEvent.layout.width)}>
              {PURPOSES.map((mode) => {
                const title = mode === "personal" ? t("onboarding.first.personal") : t("onboarding.first.pro");
                const text = mode === "personal" ? t("onboarding.first.personalText") : t("onboarding.first.proText");
                return (
                  <OptionTile
                    key={mode}
                    pressed={false}
                    label={`${title}. ${text}`}
                    style={styles.card}
                    onPress={() => (mode === "personal" ? void create("personal") : setPro(true))}
                  >
                    {cardWidth > 0 ? (
                      <PurposeScene kind={mode} chosen={false} width={cardWidth} you={{ name: youName, photo }} />
                    ) : null}
                    <View style={styles.words}>
                      <Text variant="subhead" tone="ink" style={styles.bold}>
                        {title}
                      </Text>
                      <Text variant="small" tone="muted">
                        {text}
                      </Text>
                    </View>
                  </OptionTile>
                );
              })}
            </View>
          </Locked>
          {failedLine}
          {unconfirmed ? <ConfirmationNote email={email} /> : null}
        </>
      ) : screen === "company" ? (
        <>
          <Locked when={busy} keepKeyboard style={styles.gap}>
            <AuthField
              key={suggested ? "suggested" : "empty"}
              value={name}
              onChangeText={(value) => {
                setName(value);
                setError(null);
              }}
              placeholder={t("onboarding.workspace.namePlaceholder")}
              accessibilityLabel={t("onboarding.first.name")}
              autoCapitalize="words"
              autoCorrect={false}
              returnKeyType="next"
              selectTextOnFocus={Boolean(suggested)}
              autoFocus
            />
            {/* What it does and its site; no files and no logo here (the Drive and Settings take them later). */}
            <CompanyFields value={company} onChange={setCompany} />
          </Locked>
          {failedLine}
          <Button
            variant="primary"
            wide
            label={t("onboarding.first.next")}
            loading={pending}
            disabled={!companyReady}
            onPress={() => void create("team")}
          />
          {unconfirmed ? <ConfirmationNote email={email} /> : null}
        </>
      ) : screen === "template" ? (
        <>
          {gallery.isLoading || (!personal && doug.isLoading) ? (
            <SkeletonList rows={3} />
          ) : pickList ? (
            <Locked when={busy} style={styles.gap}>
              {pickList.members.map((m) => {
                const here = dougLeadHere(pickList, m.handle);
                const crew = pickList.crew[m.handle]?.length ?? 0;
                return (
                  <OptionTile
                    key={m.handle}
                    pressed={here || checked.has(m.handle)}
                    label={[
                      m.name,
                      m.role,
                      m.line,
                      crew > 0 ? t("onboarding.first.pickCrew", { count: crew }) : "",
                      here ? t("onboarding.first.pickHere") : "",
                    ]
                      .filter(Boolean)
                      .join(". ")}
                    onPress={() => (here ? undefined : toggle(m.handle))}
                  >
                    <View style={styles.choice}>
                      <Text variant="subhead" tone="ink" style={styles.bold} numberOfLines={2}>
                        {m.name}
                      </Text>
                      <Text variant="small" tone="ink">
                        {m.role}
                      </Text>
                      <Text variant="small" tone="muted">
                        {m.line}
                      </Text>
                      {crew > 0 ? (
                        <Text variant="caption" tone="faint">
                          {t("onboarding.first.pickCrew", { count: crew })}
                        </Text>
                      ) : null}
                      {here ? (
                        <Text variant="caption" tone="faint">
                          {t("onboarding.first.pickHere")}
                        </Text>
                      ) : null}
                    </View>
                  </OptionTile>
                );
              })}
              <Button
                variant="primary"
                wide
                label={t("onboarding.first.pickCreate", { count: checkedCount })}
                loading={apply.isPending}
                disabled={checkedCount === 0}
                onPress={() => pick("doug", dougPickHandles(pickList, checked))}
              />
              {freeHandles.length > 1 ? (
                <Button
                  variant="ghost"
                  wide
                  label={t(allChecked ? "onboarding.first.pickClear" : "onboarding.first.pickAll")}
                  onPress={() => setPicked(new Set(allChecked ? [] : freeHandles))}
                />
              ) : null}
            </Locked>
          ) : (
            <Locked when={busy} style={styles.gap}>
              {dougAway.unavailable ? (
                <DougUnavailable unavailable={dougAway.unavailable} asking={dougAway.asking} onRetry={dougAway.retry} />
              ) : null}
              {shownChoices.map((choice) => (
                <OptionTile
                  key={choice.id}
                  pressed={apply.isPending && apply.variables?.templateId === choice.id}
                  label={[choice.name, choice.sub, choice.basic ? t("dougTeam.unavailable.basic") : ""]
                    .filter(Boolean)
                    .join(". ")}
                  onPress={() => pick(choice.id)}
                >
                  <View style={styles.choice}>
                    <View style={styles.choiceHead}>
                      <Text variant="subhead" tone="ink" style={[styles.bold, styles.grow]} numberOfLines={2}>
                        {choice.name}
                      </Text>
                      {choice.recommended ? <Chip label={t("hosting.recommended")} /> : null}
                    </View>
                    {choice.sub ? (
                      <Text variant="small" tone="muted">
                        {choice.sub}
                      </Text>
                    ) : null}
                    {choice.basic ? (
                      <Text variant="small" tone="ink">
                        {t("dougTeam.unavailable.basic")}
                      </Text>
                    ) : null}
                    <Text variant="caption" tone="faint">
                      {t("onboarding.first.agents", { count: choice.agents.length })}
                    </Text>
                  </View>
                </OptionTile>
              ))}
              {!allTeams && choices.length > FIRST_TEAMS ? (
                <Button variant="ghost" wide label={t("onboarding.first.allTeams")} onPress={() => setAllTeams(true)} />
              ) : null}
            </Locked>
          )}
          {failedLine}
          <Button
            variant="secondary"
            wide
            label={t("onboarding.first.skip")}
            disabled={busy}
            onPress={() => void keep("agents")}
          />
        </>
      ) : screen === "plan" && orgId ? (
        <>
          <PlanStep
            orgId={orgId}
            team={team}
            mayPay={paysHere(can(mine, "manage_billing"))}
            leaving={pending}
            onEnter={() => void open()}
          />
          {failedLine}
        </>
      ) : screen === "ai" ? (
        <>
          {failedLine}
          <Button
            variant="primary"
            wide
            label={t("connectAi.title.any")}
            loading={pending}
            onPress={() => void open(true)}
          />
          <Button
            variant="secondary"
            wide
            label={t("onboarding.flow.ai.later")}
            disabled={busy}
            onPress={() => void keep("ai")}
          />
        </>
      ) : screen === "people" ? (
        <>
          <Locked when={busy} keepKeyboard>
            <TextArea
              value={emails}
              onChangeText={setEmails}
              placeholder={t("members.emailsPlaceholder")}
              accessibilityLabel={t("onboarding.flow.people.title")}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              minHeight={88}
              scrollEnabled={false}
            />
          </Locked>
          {failedLine}
          <Button
            variant="primary"
            wide
            label={t("onboarding.flow.people.send")}
            loading={pending}
            disabled={typedEmails(emails).length === 0}
            onPress={() => void sendInvites()}
          />
          <Button
            variant="secondary"
            wide
            label={t("onboarding.flow.people.later")}
            disabled={busy}
            onPress={() => void open()}
          />
        </>
      ) : null}
    </AuthScaffold>
  );
}

/**
 * The note that the sign-up's confirmation link went to the person's address, with a new link a tap away; gone once
 * `me` says the address is confirmed.
 */
function ConfirmationNote({ email }: { email: string }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const [sent, setSent] = useState<"no" | "sending" | "sent" | "failed">("no");
  const resend = async () => {
    setSent("sending");
    const res = await authClient()
      .sendVerificationEmail({ email })
      .catch(() => null);
    setSent(res && !res.error ? "sent" : "failed");
  };
  return (
    <View style={styles.note} accessibilityLiveRegion="polite">
      <LineIcon name="mail" size={15} color={c.faint} variant="small" />
      <View style={styles.grow}>
        <Text variant="small" tone="muted">
          {sent === "sent" ? t("auth.newLinkSent", { email }) : t("onboarding.confirmation.sent", { email })}
        </Text>
        {sent === "sent" ? null : (
          <Pressable
            onPress={() => void resend()}
            disabled={sent === "sending"}
            accessibilityRole="button"
            // A 20-point line: 12 of slop around it reaches the 44-point target.
            hitSlop={12}
            style={({ pressed }) => [styles.linkButton, pressed ? styles.pressed : null]}
          >
            <Text variant="small" style={styles.bold}>
              {t("auth.sendNewLink")}
            </Text>
          </Pressable>
        )}
        {sent === "failed" ? (
          <Text variant="small" tone="danger">
            {t("mobile.app.failed")}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** Between the first question's two cards. */
const CARD_GAP = 10;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  wait: { alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  gap: { gap: 12 },
  cards: { flexDirection: "row", gap: CARD_GAP, alignItems: "stretch" },
  // Edge to edge for the drawing; the words keep the card's own padding.
  card: { flex: 1, padding: 0, overflow: "hidden" },
  words: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12, gap: 2 },
  choice: { gap: 4 },
  choiceHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingTop: 8 },
  linkButton: { alignSelf: "flex-start", marginTop: 2 },
  pressed: { opacity: 0.6 },
});
