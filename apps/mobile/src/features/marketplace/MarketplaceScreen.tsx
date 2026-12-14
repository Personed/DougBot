import {
  type ImportMarketplaceBotResult,
  type MarketplaceBotView,
  type MarketplaceCatalogView,
  type MarketplaceOperationView,
  type MarketplaceSkillView,
  useApplyTeamTemplate,
  useDougTemplate,
  useDougUnavailable,
  useImportMarketplaceBot,
  useMarketplaceCatalog,
} from "@talos/client";
import { categoryName } from "@talos/client/lib/marketplace-words";
import { missingDougAgents } from "@talos/client/lib/team-plan";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import {
  AgentAvatar,
  Button,
  Card,
  Chip,
  EmptyState,
  SCREEN_X,
  SearchField,
  SectionHeader,
  Segmented,
  SkeletonList,
  Text,
  useToast,
  weights,
} from "@/ui";
import { router } from "@/ui/navigation";
import { fullLook } from "../agents/edit";
import { useOpenDm } from "../new/useOpenDm";
import { DougUnavailable } from "../onboarding/DougUnavailable";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { dougFound, MARKETPLACE_TABS, type MarketplaceTab, marketplaceShown, operationFaces } from "./logic";
import { InstallOperationSheet, SendSkillSheet } from "./sheets";
import { useMarketplaceSay, useMarketplaceWords } from "./words";

/**
 * The Marketplace on the phone (docs/adr/doug-0114-marketplace-bots-skills.md): the same catalog the web reads, the
 * online feed's items included (doug-0151), with the Doug team's highlight first (doug-0051, addendum 2026-12-09).
 * Each team, bot and skill is taken from here: a team installed for a project, a bot imported, a skill sent to bots.
 * Publishing stays on the web.
 */
export function MarketplaceScreen() {
  return (
    <SheetHostProvider>
      <MarketplaceBody />
    </SheetHostProvider>
  );
}

function MarketplaceBody() {
  const { i18n } = useTranslation();
  const orgId = useOrgId();
  const w = useMarketplaceWords();
  const catalog = useMarketplaceCatalog(orgId, { locale: i18n.language });
  const pull = usePullRefresh(catalog.refetch);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<MarketplaceTab>("all");
  const data = catalog.data;
  const shown = marketplaceShown(data, tab, query);
  return (
    <PushedLargeTitle
      title={w.title}
      keyboard
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <View style={styles.page}>
        <Text variant="subhead" tone="muted">
          {w.subtitle}
        </Text>
        <SearchField value={query} onChangeText={setQuery} placeholder={w.search} accessibilityLabel={w.search} />
        <Segmented
          wide
          items={MARKETPLACE_TABS.map((key) => ({ key, label: w.tabs[key] }))}
          value={tab}
          onChange={(key) => setTab(key as MarketplaceTab)}
        />
        {shown.doug ? <DougSection query={query} canAdd={data?.permissions.canImportBots ?? false} /> : null}
        {catalog.isLoading ? <SkeletonList rows={4} /> : null}
        {catalog.isError && !data ? <LoadFailed onRetry={() => void catalog.refetch()} /> : null}
        {data && shown.found === 0 ? (
          <EmptyState
            size="panel"
            icon="search"
            title={w.empty.title}
            subtitle={w.empty.text}
            action={
              <Button
                variant="secondary"
                label={w.empty.reset}
                onPress={() => {
                  setQuery("");
                  setTab("all");
                }}
              />
            }
          />
        ) : null}
        {data ? <Lists data={data} shown={shown} /> : null}
      </View>
    </PushedLargeTitle>
  );
}

function Lists({ data, shown }: { data: MarketplaceCatalogView; shown: ReturnType<typeof marketplaceShown> }) {
  const w = useMarketplaceWords();
  const canTake = data.permissions.canImportBots;
  return (
    <>
      {shown.operations.length > 0 ? (
        <Group title={w.tabs.operations} count={shown.operations.length}>
          {shown.operations.map((op) => (
            <OperationCard key={op.id} operation={op} canInstall={canTake} />
          ))}
        </Group>
      ) : null}
      {shown.bots.length > 0 ? (
        <Group title={w.tabs.bots} count={shown.bots.length}>
          {shown.bots.map((bot) => (
            <BotCard key={bot.id} bot={bot} canImport={canTake} />
          ))}
        </Group>
      ) : null}
      {shown.skills.length > 0 ? (
        <Group title={w.tabs.skills} count={shown.skills.length}>
          {shown.skills.map((skill) => (
            <SkillCard key={skill.id} skill={skill} data={data} />
          ))}
        </Group>
      ) : null}
    </>
  );
}

/**
 * The Doug team's agents this workspace lacks, each added in one press to the team here, or, while the server can't
 * open the team's texts, its card saying why with a way to try again. Every member sees it; who may not create agents
 * reads it without the button.
 */
function DougSection({ query, canAdd }: { query: string; canAdd: boolean }) {
  const { i18n } = useTranslation();
  const orgId = useOrgId();
  const w = useMarketplaceWords();
  const say = useMarketplaceSay();
  const toast = useToast();
  const doug = useDougTemplate(orgId, i18n.language);
  const away = useDougUnavailable(orgId, i18n.language);
  const apply = useApplyTeamTemplate(orgId);
  const [adding, setAdding] = useState<string | null>(null);
  if (away.unavailable && !query.trim())
    return (
      <Group title={w.doug.title}>
        <DougUnavailable unavailable={away.unavailable} asking={away.asking} onRetry={away.retry} />
      </Group>
    );
  const missing = dougFound(missingDougAgents(doug.data), query);
  if (missing.length === 0) return null;
  const add = (m: (typeof missing)[number]) => {
    setAdding(m.handle);
    apply.mutate(
      { templateId: "doug", locale: i18n.language, handles: m.adds, add: true },
      {
        onSuccess: (out) =>
          out.state === "created"
            ? toast({ title: w.doug.added(m.name), icon: "check" })
            : toast({ title: w.doug.failed(m.name), icon: "x" }),
        onError: (e) => toast({ title: say(e), icon: "x" }),
        onSettled: () => setAdding(null),
      },
    );
  };
  return (
    <Group title={w.doug.title} count={missing.length}>
      {missing.map((m) => (
        <Item key={m.handle}>
          <Who
            face={
              <AgentAvatar
                agent={{ ...fullLook(undefined), id: m.handle, name: m.name, handle: m.handle, role: m.role }}
                size={FACE}
                live={false}
              />
            }
            name={m.name}
            meta={`@${m.handle}`}
            chip={<Chip icon="star" label={w.doug.chip} />}
          />
          <Text variant="subhead" tone="muted">
            {m.role}
          </Text>
          <Text variant="body">{m.line}</Text>
          {m.crew > 0 ? (
            <Text variant="footnote" tone="muted">
              {w.doug.crew(m.crew)}
            </Text>
          ) : null}
          {canAdd ? (
            <Button
              variant="primary"
              wide
              label={w.doug.add}
              hint={w.doug.addNamed(m.name)}
              loading={adding === m.handle}
              disabled={adding !== null}
              onPress={() => add(m)}
            />
          ) : null}
        </Item>
      ))}
    </Group>
  );
}

function OperationCard({ operation, canInstall }: { operation: MarketplaceOperationView; canInstall: boolean }) {
  const w = useMarketplaceWords();
  const sheet = useSheet();
  const routines = operation.members.reduce((n, m) => n + m.routines.length, 0);
  return (
    <Item>
      <View style={styles.faces}>
        {operationFaces(operation).map((face) => (
          <AgentAvatar
            key={face.key}
            agent={{
              ...fullLook(face.appearance),
              id: face.key,
              name: face.name,
              handle: face.handle,
              role: face.role,
            }}
            size={FACE}
            live={false}
          />
        ))}
      </View>
      <Text variant="body" style={styles.name}>
        {operation.name}
      </Text>
      <Text variant="body">{operation.summary}</Text>
      <Text variant="footnote" tone="muted">
        {[
          categoryName(w, operation.category),
          w.operation.team(operation.members.length),
          w.operation.routines(routines),
        ].join(" · ")}
      </Text>
      {canInstall ? (
        <Button
          variant="primary"
          wide
          label={w.operation.install}
          hint={w.operation.installNamed(operation.name)}
          onPress={() => sheet.open(<InstallOperationSheet operation={operation} />)}
        />
      ) : (
        <Text variant="footnote" tone="muted">
          {w.operation.noInstall}
        </Text>
      )}
    </Item>
  );
}

function BotCard({ bot, canImport }: { bot: MarketplaceBotView; canImport: boolean }) {
  const { i18n } = useTranslation();
  const orgId = useOrgId();
  const w = useMarketplaceWords();
  const say = useMarketplaceSay();
  const toast = useToast();
  const imported = useBotImported();
  const importBot = useImportMarketplaceBot(orgId);
  const go = () =>
    importBot.mutate(
      { itemId: bot.id, input: { locale: i18n.language } },
      { onSuccess: imported, onError: (e) => toast({ title: say(e), icon: "x" }) },
    );
  const installedId = bot.installed ? bot.installedAgentId : null;
  return (
    <Item>
      <Who
        face={
          <AgentAvatar
            agent={{ ...fullLook(bot.appearance), id: bot.id, name: bot.name, handle: bot.handle, role: bot.role }}
            size={FACE}
            live={false}
          />
        }
        name={bot.name}
        meta={`@${bot.handle}`}
        chip={<SourceChip item={bot} />}
      />
      <Text variant="subhead" tone="muted">
        {bot.role}
      </Text>
      <Text variant="body">{bot.summary}</Text>
      <Text variant="footnote" tone="muted">
        {[
          categoryName(w, bot.category),
          // A count of none says nothing.
          bot.skills.length > 0 ? w.count.skills(bot.skills.length) : null,
          bot.knowledge.length > 0 ? w.count.knowledge(bot.knowledge.length) : null,
          bot.authorName ? w.by(bot.authorName) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {installedId ? (
        <Button
          variant="secondary"
          wide
          label={w.openBot}
          hint={w.openBotNamed(bot.name)}
          onPress={() => router.push(`/agent/${installedId}`)}
        />
      ) : canImport ? (
        <Button
          variant="primary"
          wide
          label={w.importBot}
          hint={w.importNamed(bot.name)}
          loading={importBot.isPending}
          onPress={go}
        />
      ) : (
        <Text variant="footnote" tone="muted">
          {w.noImport}
        </Text>
      )}
    </Item>
  );
}

function SkillCard({ skill, data }: { skill: MarketplaceSkillView; data: MarketplaceCatalogView }) {
  const w = useMarketplaceWords();
  const sheet = useSheet();
  const holders = skill.assignedAgentIds.length;
  return (
    <Item>
      <Who name={skill.name} meta={skill.authorName ? w.by(skill.authorName) : ""} chip={<SourceChip item={skill} />} />
      <Text variant="body">{skill.summary || skill.description}</Text>
      <Text variant="footnote" tone="muted">
        {[categoryName(w, skill.category), holders > 0 ? w.inBots(holders) : skill.installed ? w.inLibrary : null]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <Button
        variant={skill.installed ? "secondary" : "primary"}
        wide
        label={skill.installed ? w.sendMore : w.sendSkill}
        hint={w.sendNamed(skill.installed ? w.sendMore : w.sendSkill, skill.name)}
        onPress={() =>
          sheet.open(
            <SendSkillSheet skill={skill} agents={data.editableAgents} admin={data.permissions.canInstallTeamSkills} />,
          )
        }
      />
    </Item>
  );
}

/** A list's heading at the screen's sides, as every list's, its cards 12 apart under it. */
function Group({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <View style={styles.group}>
      <View style={styles.bleed}>
        <SectionHeader title={title} {...(count !== undefined ? { count } : {})} />
      </View>
      <View style={styles.list}>{children}</View>
    </View>
  );
}

/** A card of the list: the kit's raised surface, its words 16 inside and 8 apart. */
function Item({ children }: { children: ReactNode }) {
  return (
    <Card>
      <View style={styles.card}>{children}</View>
    </Card>
  );
}

/** A card's first line: its face (a skill has none), name and @ or author, and its chip at the end. */
function Who({ face, name, meta, chip }: { face?: ReactNode; name: string; meta: string; chip?: ReactNode }) {
  return (
    <View style={styles.who}>
      {face}
      <View style={styles.grow}>
        <Text variant="body" style={styles.name}>
          {name}
        </Text>
        {meta ? (
          <Text variant="footnote" tone="muted">
            {meta}
          </Text>
        ) : null}
      </View>
      {chip}
    </View>
  );
}

/** "Workspace" or "Comunidade" on what someone published, here or on every server through the feed (doug-0151). */
function SourceChip({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const w = useMarketplaceWords();
  if (item.source === "feed") return <Chip label={w.feed.chip} />;
  return item.source === "listing" ? <Chip label={w.visibility[item.visibility]} /> : null;
}

/** Says a bot arrived and with what, its conversation one press away. */
function useBotImported() {
  const w = useMarketplaceWords();
  const toast = useToast();
  const openDm = useOpenDm();
  return ({ agent, skills, knowledgeCount, renamedHandle }: ImportMarketplaceBotResult) =>
    toast({
      title: w.botImported(agent.name, skills.length, knowledgeCount),
      ...(renamedHandle ? { subtitle: w.renamed(agent.handle) } : {}),
      agent: { ...fullLook(agent.appearance), id: agent.id, name: agent.name, handle: agent.handle, role: agent.role },
      action: { label: w.openChat, onPress: () => void openDm({ agentId: agent.id }) },
    });
}

const FACE = 32;

const styles = StyleSheet.create({
  page: { gap: 16, paddingHorizontal: SCREEN_X },
  // The page's 16 less the heading's own 18 above its words: 24 from what is above, the lists' rhythm.
  group: { marginTop: -10 },
  bleed: { marginHorizontal: -SCREEN_X },
  list: { gap: 12 },
  card: { padding: 16, gap: 8 },
  who: { flexDirection: "row", alignItems: "center", gap: 12 },
  grow: { flex: 1 },
  name: { fontWeight: weights.semibold },
  faces: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
});
