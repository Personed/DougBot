import type { MarketplaceBotView, MarketplaceOperationView, MarketplaceSkillView } from "@talos/client";
import { useImportMarketplaceBot, useMarketplaceCatalog, useSyncMarketplaceOrg } from "@talos/client";
import { Button, EmptyState, FilterToggle, GroupHeading, PageHeader, SearchField, Segmented, Toolbar } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { BotCard } from "@/components/marketplace/BotCard";
import { BotDetailDialog } from "@/components/marketplace/BotDetailDialog";
import { DougHighlight } from "@/components/marketplace/DougHighlight";
import { useBotImported } from "@/components/marketplace/hooks";
import { OperationCard } from "@/components/marketplace/OperationCard";
import { OperationDialog } from "@/components/marketplace/OperationDialog";
import { PublishMarketplaceDialog } from "@/components/marketplace/PublishMarketplaceDialog";
import { SendSkillDialog } from "@/components/marketplace/SendSkillDialog";
import { SkillCard } from "@/components/marketplace/SkillCard";
import { SkillDetailDialog } from "@/components/marketplace/SkillDetailDialog";
import { searchItems } from "@/components/marketplace/search";
import { categoryName, useMarketplaceError, useMarketplaceWords } from "@/components/marketplace/words";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./marketplace.css";

import { isMarketplaceTab, MARKETPLACE_TABS, type MarketplaceTab } from "./marketplace-tabs";

export { isMarketplaceTab, MARKETPLACE_TABS, type MarketplaceTab };

/**
 * The Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md): the ready-made bots and skills, and what this
 * workspace and the server's others published. A bot comes with one click, a skill goes to the bots picked. The whole
 * catalog comes once and is narrowed here, so typing and switching never wait on the server.
 */
export function MarketplacePage({
  tab,
  category,
  onFilter,
}: {
  tab: MarketplaceTab;
  category?: string;
  onFilter: (next: { tab: MarketplaceTab; category?: string }) => void;
}) {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const toast = useToast();
  const say = useMarketplaceError();
  const catalog = useMarketplaceCatalog(org.id, { locale: i18n.language });
  const importBot = useImportMarketplaceBot(org.id);
  const syncOrg = useSyncMarketplaceOrg(org.id);
  const imported = useBotImported();
  const [importing, setImporting] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [published, setPublished] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [bot, setBot] = useState<MarketplaceBotView | null>(null);
  const [operation, setOperation] = useState<MarketplaceOperationView | null>(null);
  const [skill, setSkill] = useState<MarketplaceSkillView | null>(null);
  const [sending, setSending] = useState<MarketplaceSkillView | null>(null);
  const data = catalog.data;
  const everything = [...(data?.bots ?? []), ...(data?.skills ?? [])];
  const allOperations = data?.operations ?? [];
  const updatesCount = everything.filter((item) => item.updateAvailable).length;
  const anyPublished = everything.some((item) => item.source === "listing");
  // Only the categories that hold something, and the one in the address, so it can always be turned off.
  const categories = (data?.categories ?? []).filter(
    (c) => c === category || [...everything, ...allOperations].some((item) => item.category === c),
  );
  // The filter goes with the last listing: its toggle would be gone, and nothing could turn it off.
  const onlyPublished = published && anyPublished;
  const narrowed = <T extends MarketplaceBotView | MarketplaceSkillView>(items: T[]) =>
    searchItems(items, query).filter(
      (item) => (!category || item.category === category) && (!onlyPublished || item.source === "listing"),
    );
  // A tab the page doesn't know shows everything, as the route does.
  const shown: MarketplaceTab = isMarketplaceTab(tab) ? tab : "all";
  const bots = data && (shown === "all" || shown === "bots") ? narrowed(data.bots) : [];
  const skills = data && (shown === "all" || shown === "skills") ? narrowed(data.skills) : [];
  // Curated only: nothing published is an operation, so "Publicados" leaves none.
  const operations =
    data && (shown === "all" || shown === "operations") && !onlyPublished
      ? searchItems(allOperations, query).filter((op) => !category || op.category === category)
      : [];
  const found = bots.length + skills.length + operations.length;
  const reset = () => {
    setQuery("");
    setPublished(false);
    onFilter({ tab });
  };
  const importNow = (item: MarketplaceBotView) => {
    setImporting(item.id);
    importBot.mutate(
      { itemId: item.id, input: { locale: i18n.language } },
      {
        onSuccess: imported,
        onError: (e) => toast.show(say(e), "error"),
        onSettled: () => setImporting(null),
      },
    );
  };
  return (
    <div className="page page--list marketplace">
      <PageHeader
        title={w.title}
        meta={w.subtitle}
        actions={
          <div className="ac-acts">
            {updatesCount > 0 && (
              <Button
                icon="refresh"
                loading={syncOrg.isPending}
                onClick={() =>
                  syncOrg.mutate(undefined, {
                    onSuccess: (res) => toast.show(w.origin.syncedAll(res.agents.length, res.skills.length)),
                    onError: (e) => toast.show(say(e), "error"),
                  })
                }
              >
                {w.origin.syncAll(updatesCount)}
              </Button>
            )}
            {data?.permissions.canPublish && (
              <Button icon="upload" onClick={() => setPublishing(true)}>
                {w.publish}
              </Button>
            )}
          </div>
        }
      />
      <Toolbar
        label={w.filters}
        search={
          <SearchField
            aria-label={w.search}
            placeholder={w.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            clearLabel={w.clearSearch}
          />
        }
      >
        <Segmented
          value={tab}
          onValueChange={(next) => onFilter({ tab: next, category })}
          label={w.view}
          options={MARKETPLACE_TABS.map((value) => ({ value, label: w.tabs[value] }))}
        />
        {anyPublished && (
          <FilterToggle pressed={onlyPublished} onPressedChange={setPublished}>
            {w.published}
          </FilterToggle>
        )}
        {categories.map((c) => (
          <FilterToggle
            key={c}
            pressed={category === c}
            onPressedChange={(on) => onFilter({ tab, category: on ? c : undefined })}
          >
            {categoryName(w, c)}
          </FilterToggle>
        ))}
      </Toolbar>
      {/* The Doug team's agents this workspace lacks, first (docs/adr/doug-0051-team-by-business.md, addendum 2026-12-06). */}
      {(shown === "all" || shown === "bots") && !category && !onlyPublished && data && (
        <DougHighlight query={query} canAdd={data.permissions.canImportBots} />
      )}
      {catalog.isLoading && <LoadingCards count={6} />}
      {catalog.isError && !data && <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />}
      {data && found === 0 && (
        <EmptyState
          size="page"
          icon="search"
          title={w.empty.title}
          actions={<Button onClick={reset}>{w.empty.reset}</Button>}
        >
          {w.empty.text}
        </EmptyState>
      )}
      {data && found > 0 && (
        <div className="ac-groups">
          {operations.length > 0 && (
            <section aria-labelledby="mp-operations">
              <GroupHeading id="mp-operations" title={w.tabs.operations} count={operations.length} />
              <ul className="mp-grid" aria-labelledby="mp-operations">
                {operations.map((op) => (
                  <li key={op.id}>
                    <OperationCard
                      operation={op}
                      canInstall={data.permissions.canImportBots}
                      onInstall={() => setOperation(op)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {bots.length > 0 && (
            <section aria-labelledby="mp-bots">
              <GroupHeading id="mp-bots" title={w.tabs.bots} count={bots.length} />
              <ul className="mp-grid" aria-labelledby="mp-bots">
                {bots.map((b) => (
                  <li key={b.id}>
                    <BotCard
                      bot={b}
                      canImport={data.permissions.canImportBots}
                      importing={importing === b.id}
                      busy={importBot.isPending}
                      onImport={() => importNow(b)}
                      onDetails={() => setBot(b)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {skills.length > 0 && (
            <section aria-labelledby="mp-skills">
              <GroupHeading id="mp-skills" title={w.tabs.skills} count={skills.length} />
              <ul className="mp-grid" aria-labelledby="mp-skills">
                {skills.map((s) => (
                  <li key={s.id}>
                    <SkillCard skill={s} onSend={() => setSending(s)} onDetails={() => setSkill(s)} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {data && operation && (
        <OperationDialog
          key={operation.id}
          operation={operation}
          canInstall={data.permissions.canImportBots}
          onClose={() => setOperation(null)}
        />
      )}
      {data && bot && (
        <BotDetailDialog
          key={bot.id}
          bot={bot}
          canImport={data.permissions.canImportBots}
          canSendToFeed={data.permissions.canSendToFeed ?? false}
          onClose={() => setBot(null)}
        />
      )}
      {skill && (
        <SkillDetailDialog
          key={skill.id}
          skill={skill}
          canSendToFeed={data?.permissions.canSendToFeed ?? false}
          onClose={() => setSkill(null)}
          onSend={() => {
            setSkill(null);
            setSending(skill);
          }}
          onBot={(id) => {
            const found = data?.bots.find((b) => b.id === id);
            if (!found) return;
            setSkill(null);
            setBot(found);
          }}
        />
      )}
      {data && sending && (
        <SendSkillDialog
          key={sending.id}
          skill={sending}
          agents={data.editableAgents}
          permissions={data.permissions}
          onClose={() => setSending(null)}
        />
      )}
      {publishing && <PublishMarketplaceDialog onClose={() => setPublishing(false)} />}
    </div>
  );
}
