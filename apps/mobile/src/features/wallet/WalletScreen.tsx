import {
  lastTopup,
  useSetWalletService,
  useWallet,
  useWalletHistory,
  useWalletReach,
  type WalletHistory,
  type WalletView,
  walletRows,
  walletUnreached,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { can } from "@talos/client/lib/permissions";
import { walletEmptyText } from "@talos/client/lib/wallet-words";
import { useTranslation } from "react-i18next";
import { RefreshControl, Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { addsCreditsHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { router } from "@/ui/navigation";
import { useErrorToast, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { Meter, usePlanTone } from "../usage/parts";
import { useTopUp, useWalletOn } from "./hooks";
import {
  balanceSub,
  historyLines,
  monthName,
  packOptions,
  serviceRowWords,
  WALLET_MARK,
  walletFacts,
  walletShows,
  walletState,
} from "./logic";

/*
 * Doug Wallet on the phone (docs/adr/doug-0135-doug-wallet.md §9), pushed from its card on Uso and from every "buy
 * credits": the web's page in the phone's shape and glass. From the top: the balance as the screen's largest number,
 * what it is worth and how long it lasts, "Adicionar créditos" for who manages billing and the month's facts; what the
 * wallet paid this month as one bar and a row per service with its switch for who configures; the packs; the history
 * for who manages billing; the line that the agents' brains connect apart. The checkout opens in the in-app browser.
 * On the iPhone the app adds no credits (`addsCredits` in `lib/store-rules.ts`): the balance shows alone, with no
 * "Adicionar créditos", no packs and no words about adding them.
 */
export function WalletScreen() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const on = useWalletOn();
  // A server that has a wallet to come and hasn't reached it: said as that, asked again by itself.
  const reach = useWalletReach();
  const unreached = walletUnreached(reach.data);
  const wallet = useWallet(orgId, on);
  const billing = can(org, "manage_billing");
  const view = wallet.data;
  const history = useWalletHistory(orgId, billing && view?.available === true);
  const pull = usePullRefresh(() =>
    unreached ? reach.refetch() : Promise.all([wallet.refetch(), billing ? history.refetch() : null]),
  );
  const state = on ? walletState(view, wallet.isLoading) : "failed";
  const topUp = useTopUp(orgId, view?.packs ?? [], `/org/${orgId}/wallet`);
  const addable = addsCreditsHere();
  return (
    <PushedLargeTitle
      title={t("wallet.title")}
      grouped
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <View style={styles.in}>
        {state === "loading" ? <SkeletonList rows={3} /> : null}
        {unreached ? (
          <EmptyState
            size="panel"
            icon="wallet"
            title={t("wallet.unreached.title")}
            subtitle={t("wallet.unreached.text")}
            action={
              <Button
                variant="secondary"
                size="sm"
                label={t("common.retry")}
                loading={reach.isFetching}
                onPress={() => void reach.refetch()}
              />
            }
          />
        ) : state === "failed" ? (
          <View style={styles.center}>
            <Text tone="muted" style={styles.centerText}>
              {on ? errorText(t, wallet.error) : t("errors.wallet.off")}
            </Text>
            {on ? (
              <Button
                variant="secondary"
                size="sm"
                label={t("mobile.common.retry")}
                onPress={() => void wallet.refetch()}
              />
            ) : null}
          </View>
        ) : null}
        {view && state !== "failed" && state !== "loading" ? (
          <>
            <BalanceCard
              view={view}
              history={history.data}
              billing={billing}
              addable={addable}
              onAdd={() => topUp.start()}
              adding={topUp.busy}
              onRetry={() => void wallet.refetch()}
              retrying={wallet.isFetching}
            />
            {topUp.pending ? (
              <Text variant="small" tone="muted" accessibilityRole="alert" style={styles.note}>
                {t("wallet.topup.pending")}
              </Text>
            ) : null}
            <MonthSection view={view} />
            {walletShows(view, billing, addable).topUp ? (
              <PacksSection view={view} busyPack={topUp.busyPack} onPick={(id) => topUp.start(id)} />
            ) : null}
            {walletShows(view, billing, addable).history && history.data ? (
              <HistorySection history={history.data} />
            ) : null}
            <View style={styles.brains}>
              <Text variant="footnote" tone="faint">
                {t("wallet.brains")}
              </Text>
              <Button
                variant="text"
                size="sm"
                label={t("wallet.brainsLink")}
                onPress={() => router.push("/ai-accounts")}
              />
            </View>
          </>
        ) : null}
      </View>
    </PushedLargeTitle>
  );
}

/** The balance card: the credits as the screen's largest number, its one action and a row of facts. */
function BalanceCard({
  view,
  history,
  billing,
  addable,
  onAdd,
  adding,
  onRetry,
  retrying,
}: {
  view: WalletView;
  history: WalletHistory | undefined;
  billing: boolean;
  /** Whether this phone adds credits at all (`lib/store-rules.ts`): the iPhone app shows the balance alone. */
  addable: boolean;
  onAdd: () => void;
  adding: boolean;
  onRetry: () => void;
  retrying: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const lang = i18n.language;
  const state = walletState(view, false);
  const shows = walletShows(view, billing, addable);
  if (state === "unavailable")
    return (
      <GlassCard style={styles.hero}>
        <Text variant="eyebrow" tone="muted">
          {t("wallet.available")}
        </Text>
        <Text variant="body" tone="ink2" accessibilityRole="alert">
          {t("wallet.unavailable")}
        </Text>
        <View style={styles.start}>
          <Button
            variant="secondary"
            size="sm"
            label={t("common.retry")}
            loading={retrying}
            disabled={retrying}
            onPress={onRetry}
          />
        </View>
      </GlassCard>
    );
  const balance = view.balance ?? 0;
  const sub = state === "empty" ? null : balanceSub(t, view, lang);
  return (
    <GlassCard style={styles.hero}>
      <Text variant="eyebrow" tone="muted">
        {t("wallet.available")}
      </Text>
      <View
        style={styles.amount}
        accessible
        accessibilityLabel={t("wallet.creditsCount", { count: balance, formatted: balance.toLocaleString(lang) })}
      >
        <RNText
          style={[styles.number, { color: c.ink }]}
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {balance.toLocaleString(lang)}
        </RNText>
        <Text variant="body" tone="muted">
          {t("wallet.credits", { count: balance })}
        </Text>
      </View>
      {state === "empty" && shows.invites ? (
        <View style={styles.lines}>
          <Text variant="callout" tone="ink">
            {t("wallet.empty.lead")}
          </Text>
          <Text variant="small" tone="muted">
            {walletEmptyText(t, view)}
          </Text>
        </View>
      ) : state !== "empty" && sub ? (
        <Text variant="small" tone="muted">
          {sub}
        </Text>
      ) : null}
      {shows.topUp ? (
        <Button variant="primary" wide label={t("wallet.add")} loading={adding} disabled={adding} onPress={onAdd} />
      ) : shows.readOnly ? (
        <Text variant="small" tone="muted">
          {t("wallet.readOnly")}
        </Text>
      ) : null}
      <View style={[styles.facts, { borderTopColor: c.line }]}>
        {walletFacts(t, view, lastTopup(history), lang).map((f) => (
          <Text key={f.label} variant="footnote" tone="muted">
            {f.label}{" "}
            <Text variant="footnote" tone="ink" style={styles.bold}>
              {f.value}
            </Text>
          </Text>
        ))}
      </View>
    </GlassCard>
  );
}

/** "O que a carteira pagou em dezembro": the month as one bar, then a row per service with its switch. */
function MonthSection({ view }: { view: WalletView }) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const set = useSetWalletService(orgId);
  const failed = useErrorToast();
  const tone = usePlanTone()("ok");
  const lang = i18n.language;
  const rows = walletRows(view);
  const total = rows.reduce((n, r) => n + r.credits, 0);
  const pending = set.isPending && set.variables ? set.variables : undefined;
  return (
    <View>
      {/* The title names the month; the web's "desde 1 dez" beside it has no room on a phone's line. */}
      <GroupedHeader>{t("wallet.month.title", { month: monthName(lang, view.month.since) })}</GroupedHeader>
      <GroupedList>
        <View key="bar" style={styles.bar}>
          {total > 0 ? (
            <Meter
              value={100}
              label={t("wallet.month.bar")}
              color={tone}
              segments={rows
                .filter((r) => r.credits > 0)
                .map((r) => ({ key: r.id, value: r.share * 100, light: tone, deep: tone }))}
            />
          ) : (
            <Text variant="small" tone="muted">
              {t("wallet.month.nothing")}
            </Text>
          )}
        </View>
        {rows.map((r) => {
          const w = serviceRowWords(t, r, lang, { editable: view.editable, pending });
          const service = r.service;
          return (
            <GroupedRow
              key={r.id}
              icon={WALLET_MARK[r.id]}
              label={w.name}
              sub={w.line}
              // The name, the month's credits and the switch on one line; what it is and its count under them at the
              // row's whole width, never cut (ui-polish rule 17).
              media
              subLines={0}
              value={w.credits}
              belowText={w.count}
              {...(w.toggle && service
                ? {
                    toggle: w.toggle.on,
                    disabled: w.toggle.still || set.isPending,
                    onPress: () => set.mutate({ service: service.id, on: !w.toggle?.on }, { onError: failed }),
                  }
                : {})}
            />
          );
        })}
      </GroupedList>
    </View>
  );
}

/** The packs, each straight to the checkout: credits, price, bonus and "Mais escolhido". */
function PacksSection({
  view,
  busyPack,
  onPick,
}: {
  view: WalletView;
  busyPack: string | null;
  onPick: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <View>
      <GroupedHeader>{t("wallet.packs.title")}</GroupedHeader>
      <GroupedList>
        {packOptions(t, view.packs, i18n.language).map((p) => (
          <GroupedRow
            key={p.key}
            icon={p.highlight ? "star" : "coin"}
            label={p.label}
            sub={p.sub}
            chevron
            disabled={busyPack !== null}
            onPress={() => onPick(p.key)}
          />
        ))}
      </GroupedList>
      <GroupedFooter>{`${t("wallet.packs.pay")} · ${t("wallet.packs.trust")}`}</GroupedFooter>
    </View>
  );
}

/** The ledger, newest first, and the top-ups still waiting on Mercado Pago. */
function HistorySection({ history }: { history: WalletHistory }) {
  const { t, i18n } = useTranslation();
  const lines = historyLines(t, history, i18n.language);
  return (
    <View>
      <GroupedHeader>{t("wallet.history.title")}</GroupedHeader>
      <GroupedList>
        {lines.length === 0 ? (
          <GroupedRow key="empty" label={t("wallet.history.empty")} faint />
        ) : (
          lines.map((l) => (
            <GroupedRow
              key={l.key}
              label={l.what}
              sub={l.when}
              value={l.credits}
              {...(l.after ? { valueNote: l.after } : {})}
              {...(l.waiting ? { subTone: "amber" as const } : {})}
            />
          ))
        )}
      </GroupedList>
    </View>
  );
}

const styles = StyleSheet.create({
  in: { paddingHorizontal: 16, gap: 16 },
  center: { alignItems: "center", gap: 12, paddingVertical: 32 },
  centerText: { textAlign: "center" },
  hero: { padding: 16, gap: 12 },
  amount: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  number: {
    fontFamily: DB_FONTES.titulo800,
    fontSize: 40,
    lineHeight: 46,
    letterSpacing: -1.4,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
  lines: { gap: 4 },
  start: { alignSelf: "flex-start" },
  facts: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 16,
    rowGap: 4,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bold: { fontWeight: "600" },
  bar: { paddingHorizontal: GROUPED_ROW.padX, paddingVertical: 14 },
  note: { paddingHorizontal: 4 },
  brains: { gap: 4, paddingHorizontal: 4, alignItems: "flex-start" },
});
