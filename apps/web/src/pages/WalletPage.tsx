import {
  isWalletServiceId,
  lastTopup,
  ledgerKindWord,
  marginPercent,
  sayablePrice,
  useSetWalletService,
  useWallet,
  useWalletHistory,
  useWalletReach,
  WALLET_COUNT_UNIT,
  WALLET_SPEND_HOME,
  type WalletHistory,
  type WalletRow,
  type WalletServiceId,
  type WalletView,
  walletPace,
  walletRows,
  walletUnreached,
  walletWorthBrl,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate, formatTime } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { walletEmptyText } from "@talos/client/lib/wallet-words";
import { Button, Card, CardHeader, cx, EmptyState, Icon, type IconName, Meter, PageHeader, Switch } from "@talos/ui";
import { Link, useSearch } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type CSSProperties, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { PackPicker, PackTrust, useTopupReturnHere } from "@/components/wallet/PackPicker";
import { useToast } from "@/lib/toast";
import "@/components/wallet/wallet.css";

/*
 * Doug Wallet (docs/adr/doug-0135-doug-wallet.md §9): the workspace's prepaid credits for every AI that isn't an
 * agent's brain. One page, in the hierarchy the owner approved: the balance card (one large number, one call to
 * action, a quiet row of facts), the month as one bar with a row per service and its switch, the packs with their
 * bonus in sight, then the history, quiet, below the fold. In the app's own glass, light and dark.
 */

/** Each service's mark. */
const MARK: Record<WalletServiceId | "other", IconName> = {
  media: "image",
  "fixed-ip": "globe",
  "house-voice": "phone",
  "gpt-live": "waveform",
  jev: "decide",
  "house-ai": "shield",
  navigator: "pointer",
  speech: "mic",
  tts: "sound",
  "web-search": "search",
  "web-scrape": "page",
  places: "pin",
  "gemini-live": "waveform",
  "phone-call": "phone",
  other: "more",
};

/** The bar's tones, in the brand's colours only (ui-polish rule 44): `wallet.css` sets them per theme. */
const TONES = 6;
const toneOf = (i: number) => `var(--wallet-tone-${(i % TONES) + 1})`;

/** "dezembro" and "1 dez" of the wallet's UTC month, whatever the reader's time zone. */
const utc = (language: string, options: Intl.DateTimeFormatOptions, iso: string) =>
  new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(new Date(iso));
const sinceDay = (language: string, iso: string) =>
  new Intl.DateTimeFormat(language, { day: "numeric", month: "short", timeZone: "UTC" })
    .formatToParts(new Date(iso))
    .map((p) =>
      p.type === "month" ? p.value.replace(/\.$/, "") : p.type === "literal" ? p.value.replace(/^ de $/, " ") : p.value,
    )
    .join("");

/**
 * The wallet of a server that hasn't reached TALOS's wallet relay yet (docs/adr/doug-0135-doug-wallet.md §7): what is
 * true, with a way to ask again. It asks by itself meanwhile and becomes the wallet once the server reaches it.
 */
export function WalletUnreachedPage({ isFetching, refetch }: { isFetching: boolean; refetch: () => unknown }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <div className="page page--narrow wallet-page">
      <PageHeader title={t("wallet.title")} meta={org.name} />
      <EmptyState
        icon="wallet"
        title={t("wallet.unreached.title")}
        actions={
          <Button loading={isFetching} onClick={() => void refetch()}>
            {t("common.retry")}
          </Button>
        }
      >
        {t("wallet.unreached.text")}
      </EmptyState>
    </div>
  );
}

export function WalletPage() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const wallet = useWallet(org.id);
  const billing = can(org, "manage_billing");
  const history = useWalletHistory(org.id, billing && wallet.data?.available === true);
  const search = useSearch({ strict: false }) as { topup?: string; add?: 1 };
  const { pending } = useTopupReturnHere(search.topup, "/org/$orgId/wallet");
  const packsRef = useRef<HTMLDivElement>(null);
  const view = wallet.data;
  const toPacks = () => {
    const box = packsRef.current;
    box?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    const pack = box?.querySelector<HTMLButtonElement>(".wallet-pack--top") ?? box?.querySelector(".wallet-pack");
    pack?.focus({ preventScroll: true });
  };
  // `?add=1` (the rail's "Recarregar", a low-balance notice): straight to the packs, once they are drawn.
  const canTopUp = view?.canTopUp === true;
  const wantsPacks = search.add === 1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the packs first show
  useEffect(() => {
    if (wantsPacks && canTopUp) toPacks();
  }, [wantsPacks, canTopUp]);
  return (
    <div className="page page--narrow wallet-page">
      {/* The page's title on the line every page's starts on; the workspace it is for beside it, as the mockup's pill. */}
      <PageHeader title={t("wallet.title")} meta={org.name} />
      {wallet.isLoading && <LoadingCards count={2} />}
      {wallet.isError && !view && <ErrorState error={wallet.error} onRetry={() => void wallet.refetch()} />}
      {view && (
        <>
          <BalanceCard
            view={view}
            history={history.data}
            onAdd={toPacks}
            onRetry={() => void wallet.refetch()}
            retrying={wallet.isFetching}
          />
          {pending && (
            <p className="wallet-note" role="status">
              {t("wallet.topup.pending")}
            </p>
          )}
          <MonthCard view={view} />
          {view.canTopUp && (
            <Card as="section" className="wallet-card wallet-buy" aria-labelledby="wallet-packs-title">
              <CardHeader
                id="wallet-packs-title"
                title={t("wallet.packs.title")}
                action={<span className="wallet-card__aside">{t("wallet.packs.pay")}</span>}
              />
              <PackPicker ref={packsRef} packs={view.packs} returnTo={`/org/${org.id}/wallet`} />
              <PackTrust />
            </Card>
          )}
          {billing && history.data && <HistoryCard history={history.data} />}
          <p className="wallet-brains">
            {t("wallet.brains")}{" "}
            <Link
              to="/org/$orgId/settings/$section"
              params={{ orgId: org.id, section: "usage" }}
              className="ac-link ac-link--muted"
            >
              {t("wallet.brainsLink")}
            </Link>
          </p>
        </>
      )}
    </div>
  );
}

/** The balance card: the workspace's credits as the page's largest number, its one action and a row of facts. */
function BalanceCard({
  view,
  history,
  onAdd,
  onRetry,
  retrying,
}: {
  view: WalletView;
  history: WalletHistory | undefined;
  onAdd: () => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const lang = i18n.language;
  const num = (n: number) => n.toLocaleString(lang);
  const brl = (n: number) => n.toLocaleString(lang, { style: "currency", currency: "BRL" });
  const worth = walletWorthBrl(view);
  const pace = walletPace(view);
  const topup = lastTopup(history);
  const empty = view.available && view.balance === 0;
  const facts: { label: string; value: string }[] = [
    { label: t("wallet.facts.month"), value: num(view.month.credits) },
    ...(topup
      ? [
          {
            label: t("wallet.facts.topup"),
            value: t("wallet.facts.topupValue", {
              amount: brl(topup.amountBrl),
              date: formatShortDate(lang, topup.approvedAt ?? topup.createdAt),
            }),
          },
        ]
      : []),
    { label: t("wallet.facts.price"), value: t("wallet.facts.priceValue", { percent: marginPercent(view.pricing) }) },
  ];
  return (
    <Card as="section" className="wallet-card wallet-hero" aria-label={t("wallet.available")}>
      {view.available && view.balance !== null ? (
        <div className="wallet-hero__body">
          <div className="wallet-hero__balance">
            <span className="wallet-hero__label">{t("wallet.available")}</span>
            <p className="wallet-hero__amount">
              <strong className="wallet-hero__number">{num(view.balance)}</strong>
              <span className="wallet-hero__unit">{t("wallet.credits", { count: view.balance })}</span>
            </p>
            {empty ? (
              <p className="wallet-hero__sub">
                <span className="wallet-hero__lead">{t("wallet.empty.lead")}</span>
                <span>{walletEmptyText(t, view)}</span>
              </p>
            ) : (
              (worth !== null || pace) && (
                <p className="wallet-hero__sub">
                  {[worth !== null ? t("wallet.worth", { amount: brl(worth) }) : null, pace ? paceWords(t, pace) : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )
            )}
          </div>
          {view.canTopUp ? (
            <Button variant="primary" size="lg" icon="plus" className="wallet-hero__add" onClick={onAdd}>
              {t("wallet.add")}
            </Button>
          ) : (
            !can(org, "manage_billing") && <p className="wallet-hero__readonly">{t("wallet.readOnly")}</p>
          )}
        </div>
      ) : (
        <div className="wallet-hero__body wallet-hero__body--off">
          <p className="wallet-hero__sub" role="status">
            {t("wallet.unavailable")}
          </p>
          <Button size="sm" loading={retrying} onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </div>
      )}
      {view.available && (
        <p className="wallet-hero__facts">
          {facts.map((f) => (
            <span key={f.label} className="wallet-hero__fact">
              {f.label} <b>{f.value}</b>
            </span>
          ))}
        </p>
      )}
    </Card>
  );
}

const paceWords = (t: TFunction, pace: NonNullable<ReturnType<typeof walletPace>>) =>
  pace.unit === "year" ? t("wallet.pace.year") : t(`wallet.pace.${pace.unit}`, { count: pace.count });

/** "O que a carteira pagou em dezembro": the month as one bar, then a row per service with its switch. */
function MonthCard({ view }: { view: WalletView }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const rows = walletRows(view);
  const total = rows.reduce((n, r) => n + r.credits, 0);
  const tones = new Map(rows.map((r, i) => [r.id, toneOf(i)]));
  return (
    <Card as="section" className="wallet-card wallet-month" aria-labelledby="wallet-month-title">
      <CardHeader
        id="wallet-month-title"
        title={t("wallet.month.title", { month: utc(lang, { month: "long" }, view.month.since) })}
        action={
          <span className="wallet-card__aside">
            {t("wallet.month.since", { date: sinceDay(lang, view.month.since) })}
          </span>
        }
      />
      {total > 0 ? (
        <Meter
          value={total}
          max={total}
          label={t("wallet.month.bar")}
          segments={rows
            .filter((r) => r.credits > 0)
            .map((r) => ({ key: r.id, value: r.credits, deep: tones.get(r.id) ?? "", light: tones.get(r.id) ?? "" }))}
        />
      ) : (
        <p className="wallet-card__quiet">{t("wallet.month.nothing")}</p>
      )}
      {rows.length > 0 && (
        <ul className="wallet-rows">
          {rows.map((r) => (
            <ServiceRow key={r.id} row={r} tone={tones.get(r.id) ?? ""} editable={view.editable} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function ServiceRow({ row, tone, editable }: { row: WalletRow; tone: string; editable: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const set = useSetWalletService(org.id);
  const lang = i18n.language;
  const s = row.service;
  const name = t(`wallet.services.${row.id}.name`);
  const own = s?.paidBy === "own";
  const platform = s?.paidBy === "platform";
  const price =
    s && sayablePrice(s.price)
      ? t(`wallet.price.${s.price.unit}`, { credits: s.price.credits.toLocaleString(lang) })
      : null;
  const line = own
    ? t("wallet.line.own")
    : platform
      ? t("wallet.line.platform")
      : [t(`wallet.services.${row.id}.line`), price].filter(Boolean).join(" · ");
  const unit = row.id === "other" ? "uses" : WALLET_COUNT_UNIT[row.id];
  const count = own
    ? t("wallet.paidBy.own")
    : platform
      ? t("wallet.paidBy.platform")
      : s && !s.on
        ? t("wallet.paidBy.off")
        : unit === "monthly"
          ? t("wallet.count.monthly")
          : t(`wallet.count.${unit}`, { count: row.calls, formatted: row.calls.toLocaleString(lang) });
  // Held at what was chosen until the answer comes back (ui-polish rule 29a).
  const checked = set.isPending && set.variables?.service === row.id ? set.variables.on : Boolean(s?.on && !own);
  return (
    <li
      className={cx("wallet-row ac-mediarow ac-mediarow--row", own && "wallet-row--still")}
      style={{ "--wallet-tone": tone } as CSSProperties}
    >
      <span className="ac-mediarow__face" aria-hidden="true">
        <span className="wallet-row__mark">
          <Icon name={MARK[row.id]} size={14} />
        </span>
      </span>
      <span className="ac-mediarow__head">
        <b className="wallet-row__name">{name}</b>
      </span>
      <span className="ac-mediarow__end">
        <span className="wallet-row__credits">{row.credits.toLocaleString(lang)}</span>
        {editable && s && (
          <Switch
            checked={checked}
            disabled={own || set.isPending}
            aria-label={t("wallet.switchLabel", { name })}
            onCheckedChange={(on) =>
              set.mutate({ service: s.id, on }, { onError: (e) => toast.show(errorText(t, e, lang)) })
            }
          />
        )}
      </span>
      <span className="ac-mediarow__body wallet-row__body">
        <span className="wallet-row__line">{line}</span>
        <span className="wallet-row__count">{count}</span>
      </span>
    </li>
  );
}

/** The ledger, newest first, and the top-ups still waiting on Mercado Pago: what, how many credits, the balance after. */
function HistoryCard({ history }: { history: WalletHistory }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const brl = (n: number) => n.toLocaleString(lang, { style: "currency", currency: "BRL" });
  const waiting = history.topups.filter((p) => p.status === "pending");
  const when = (iso: string) => `${formatShortDate(lang, iso)} ${formatTime(lang, iso)}`;
  // A charge by its service's name; one under an id outside the list by its home's (`phone`: the house voice).
  const what = (row: WalletHistory["ledger"][number]) => {
    if (row.kind !== "usage" || !row.service) return t(`wallet.history.kinds.${ledgerKindWord(row.kind)}`);
    const id = isWalletServiceId(row.service) ? row.service : (WALLET_SPEND_HOME[row.service] ?? "other");
    return t(`wallet.services.${id}.name`);
  };
  const signed = (n: number) =>
    n > 0 ? `+${n.toLocaleString(lang)}` : n < 0 ? `−${Math.abs(n).toLocaleString(lang)}` : "0";
  return (
    <Card as="section" className="wallet-card wallet-history" aria-labelledby="wallet-history-title">
      <CardHeader id="wallet-history-title" title={t("wallet.history.title")} />
      {history.ledger.length === 0 && waiting.length === 0 ? (
        <p className="wallet-card__quiet">{t("wallet.history.empty")}</p>
      ) : (
        <ul className="wallet-ledger">
          {waiting.map((p) => (
            <li key={p.id} className="wallet-ledger__row">
              <span className="wallet-ledger__what">
                <span>{t("wallet.history.waiting", { amount: brl(p.amountBrl) })}</span>
                <span className="wallet-ledger__when">{when(p.createdAt)}</span>
              </span>
              <span className="wallet-ledger__credits wallet-ledger__credits--waiting">{signed(p.credits)}</span>
            </li>
          ))}
          {history.ledger.map((row) => (
            <li key={row.id} className="wallet-ledger__row">
              <span className="wallet-ledger__what">
                <span>{what(row)}</span>
                <span className="wallet-ledger__when">{when(row.createdAt)}</span>
              </span>
              <span className="wallet-ledger__end">
                <span className={cx("wallet-ledger__credits", row.credits > 0 && "wallet-ledger__credits--in")}>
                  {signed(row.credits)}
                </span>
                <span className="wallet-ledger__after">
                  {t("wallet.history.balance", { balance: row.balanceAfter.toLocaleString(lang) })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Route body kept with `WalletPage` so the route file avoids pulling `@talos/client` into the initial entry. */
export function WalletRouteView() {
  const reach = useWalletReach();
  return walletUnreached(reach.data) ? <WalletUnreachedPage {...reach} /> : <WalletPage />;
}
