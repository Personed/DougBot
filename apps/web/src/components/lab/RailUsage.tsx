/*
 * The person's AI usage on the lab's rail (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): one button, above
 * Configurações (the owner, 27 November 2026: a ring per AI crowded the rail). A chart icon with a dot of the tightest
 * AI's colour when one runs low (amber under 30% left, red under 10% left or at the limit, `ringLevel`); resting the
 * pointer on it opens the lab's card with every AI the person and their workspace connected (each window's bar of what
 * is left, its pace and when it renews; an AI that tells no windows says so) and Doug Wallet's credits where the
 * server has the wallet (the Mídia credits on a server from before it); a click opens Configurações › Uso. Nothing shows while nothing is connected.
 */
import type { Credential, PlanUsage } from "@talos/client";
import { useAiAccounts, useCredentials, useMediaOverview, useWallet } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { providerLabel } from "@talos/client/lib/providers";
import { Icon, type PlanLevel, Popover, planState, planWindows, useHoverCard } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useDirectory } from "@/hooks/useDirectory";
import { connectedPlanLines, planMeterText } from "@/lib/plan-usage";
import { useOrg } from "../org-context";
import { useMediaOn } from "../sidebar-setup-hooks";
import { useWalletOn } from "../wallet/wallet-links";

const LazyRailUsageCard = lazy(() => import("./RailUsageCard").then((m) => ({ default: m.RailUsageCard })));

/** As long as the lab's hover cards wait before opening. */
const OPEN_MS = 250;

const MAKER_ALIAS: Record<string, string> = {
  anthropic: "claude",
  claude_code: "claude",
  codex: "openai",
  antigravity: "gemini",
  moonshot: "kimi",
  zen: "opencode",
  enterprise: "gemini",
};

type Window = ReturnType<typeof planWindows<PlanUsage["windows"][number]>>[number];

/** One connected AI: a plan (with its windows once known) or a workspace's API key (none). */
export interface AiRow {
  key: string;
  logo: string;
  name: string;
  /** A plan's usage; null for a plan nobody read yet. */
  usage: PlanUsage | null;
  /** An API key: its maker says no limits here. */
  apiKey: boolean;
}

/** What is left of a window, as the lab rounds it. */
const leftOf = (used: number) => Math.max(0, Math.round(100 - used));

/**
 * As the lab draws it (talos-079 `usageTone`): the arc is what is left of a window, so a fresh plan is a full green
 * ring; amber under 30% left, red under 10% left or at the limit.
 */
function ringLevel(used: number, limited = false): PlanLevel {
  const left = 100 - used;
  if (limited || left <= 0) return "limited";
  if (left < 10) return "critical";
  return left < 30 ? "almost" : "ok";
}

const windowsOf = (row: AiRow): Window[] => (row.usage ? planWindows(row.usage) : []);

/** What is left of a row's tightest window; 100 for one that tells none. */
function rowLeft(row: AiRow): number {
  if (!row.usage) return 100;
  const { state, used } = planState(row.usage);
  return state === "limited" ? 0 : leftOf(used);
}

/** One maker's AIs (the lab's ring): its tightest row that tells windows sets its level. */
interface Ring {
  rows: AiRow[];
}
const ringRow = (ring: Ring): AiRow => {
  const read = ring.rows.filter((r) => windowsOf(r).length > 0);
  return (read.length > 0 ? read : ring.rows).reduce((a, b) => (rowLeft(b) < rowLeft(a) ? b : a));
};
const ringButtonLevel = (ring: Ring): PlanLevel => {
  const row = ringRow(ring);
  if (!row.usage) return "ok";
  const { state, used } = planState(row.usage);
  return ringLevel(used, state === "limited");
};
/** A maker's rows on one ring (the lab's `providerRings`), in the order they came. */
function byMaker(rows: readonly AiRow[]): Ring[] {
  const groups = new Map<string, AiRow[]>();
  for (const r of rows) {
    const maker = MAKER_ALIAS[r.logo.toLowerCase()] ?? r.logo;
    groups.set(maker, [...(groups.get(maker) ?? []), r]);
  }
  return [...groups.values()].map((group) => ({ rows: group }));
}

/** The workspace's API keys as AIs: one per key, its maker's name (and its own where the maker has two). */
function keyRows(keys: readonly Credential[]): AiRow[] {
  const live = keys.filter((k) => !k.revokedAt && !k.copyOf);
  return live.map((k) => {
    const maker = providerLabel(k.provider);
    const twins = live.filter((o) => o.provider === k.provider).length > 1;
    const name = k.provider === "custom" ? k.label : twins && k.label !== maker ? `${maker} · ${k.label}` : maker;
    return { key: `key:${k.id}`, logo: k.provider, name, usage: null, apiKey: true };
  });
}

/** A ring's name: its AIs, each with what is left of its windows. */
function useRingLabel() {
  const { t, i18n } = useTranslation();
  const text = planMeterText(t, i18n.language);
  return (rows: readonly AiRow[]) =>
    t("lab.aiUsageOf", {
      plans: rows
        .map((r) => {
          const left = windowsOf(r).map(
            (w) => `${text.window(w)} ${t("lab.aiUsageLeft", { percent: leftOf(w.used) })}`,
          );
          return [
            r.name,
            ...(left.length ? left : [r.apiKey ? t("lab.aiUsageNoReading") : t("lab.aiUsageNoLimit")]),
          ].join(", ");
        })
        .join("; "),
    });
}

/** One button on the rail with the lab's card beside it. */
function RailCardButton({
  label,
  className,
  level,
  renderCard,
  onOpen,
  ring,
  children,
}: {
  label: string;
  className: string;
  level?: PlanLevel;
  renderCard: () => React.ReactNode;
  onOpen: () => void;
  ring?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const hover = useHoverCard(OPEN_MS);
  // Looking at a ring's card: the plans' usage is read again (it comes back as `machine.updated`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: once each time it opens
  useEffect(() => {
    if (hover.open && ring) void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [hover.open]);
  return (
    <Popover
      hover={hover}
      side="left"
      align="end"
      sideOffset={12}
      label={t("lab.aiUsage")}
      className="lab-usage__card"
      trigger={
        <button
          type="button"
          className={`lab-rail__button ${className}`}
          data-level={level}
          data-ring={ring ? "" : undefined}
          aria-label={label}
          // A click opens the page, as the lab's ring does; the card is the pointer's.
          onClick={(e) => {
            e.preventDefault();
            hover.close();
            onOpen();
          }}
        >
          {children}
        </button>
      }
    >
      {hover.open ? renderCard() : null}
    </Popover>
  );
}

/** The worst of the AIs' states, for the one button's dot: what is tightest (ok when all have room). */
const RANK: PlanLevel[] = ["ok", "almost", "critical", "limited"];
function worstLevel(rows: readonly AiRow[]): PlanLevel {
  return byMaker(rows)
    .map(ringButtonLevel)
    .reduce<PlanLevel>((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a), "ok");
}

/**
 * The person's usage as one button on the rail, above Configurações (the owner, 27 November 2026: the rings one per AI
 * crowded the rail): a chart icon, a dot of the tightest AI's colour when one runs low, and, on the pointer or a click,
 * the card with every AI connected and the Mídia credits. A click also opens Configurações › Uso. Nothing shows while
 * nothing is connected.
 */
export function useRailUsageButton() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const navigate = useNavigate();
  const dir = useDirectory(org.id);
  const label = useRingLabel();
  const ai = useAiAccounts(org.id);
  const keys = useCredentials(org.id, can(org, "manage_credentials")).data;
  // The credits are Doug Wallet's where the server has it (the same view as the rail's balance, so the two never
  // disagree); the Mídia page's on a server from before the wallet.
  const walletOn = useWalletOn();
  const wallet = useWallet(org.id, walletOn).data;
  const mediaOn = useMediaOn() && !walletOn;
  const media = useMediaOverview(org.id, mediaOn).data;
  const rows: AiRow[] = [
    ...connectedPlanLines(t, ai.data, dir.agents, me.user.id).map((p) => ({ ...p, apiKey: false })),
    ...keyRows(keys ?? []),
  ];
  const credits = walletOn
    ? wallet?.available && wallet.balance !== null
      ? wallet.balance
      : null
    : mediaOn && media
      ? media.balance
      : null;
  const creditsName = walletOn ? t("wallet.title") : t("shell.media");
  if (rows.length === 0 && credits === null) return null;
  const level = rows.length > 0 ? worstLevel(rows) : "ok";
  return (
    <RailCardButton
      ring={rows.length > 0}
      label={rows.length > 0 ? `${t("lab.usage")} · ${label(rows)}` : t("lab.usage")}
      className="lab-usage-one"
      level={level}
      renderCard={() => (
        <Suspense fallback={null}>
          <LazyRailUsageCard rows={rows} credits={credits} creditsName={creditsName} walletOn={walletOn} />
        </Suspense>
      )}
      onOpen={() => void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section: "usage" } })}
    >
      <Icon name="chart" />
      {level !== "ok" && <span className="lab-usage-one__dot" data-level={level} aria-hidden="true" />}
    </RailCardButton>
  );
}
