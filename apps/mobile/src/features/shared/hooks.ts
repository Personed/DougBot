import {
  type Agent,
  type Edition,
  type Member,
  type RealtimeConnection,
  useAllAgents,
  useAuthConfig,
  useComputerSetup,
  useFormerAgents,
  useMachines,
  useMe,
  useMembers,
} from "@talos/client";
import { computerEdition } from "@talos/client/lib/computer";
import { formerById } from "@talos/client/lib/directory";
import { errorText } from "@talos/client/lib/errors";
import { clockHour } from "@talos/client/lib/format";
import { namesComputers } from "@talos/client/lib/machines";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import { haptics, rememberAgentLooks, useTheme, useToast } from "@/ui";
import { agentLook, daysAgo, displayCase, type PacedClock, pacedClock, whenKind } from "./logic";

/** The current organization's id. */
export function useOrgId(): string {
  return useOrg().orgId;
}

/**
 * Which words the computers get here: the Cloud's or self-host's (`computerEdition`). The server's
 * `workspaceComputer` until the workspace's setup answers, so it is known from boot; null while neither has said.
 */
export function useEdition(): Edition | null {
  return computerEdition(useComputerSetup(useOrgId()).data, useAuthConfig().data?.workspaceComputer);
}

/** Whether lines about where things run name the computer here (`namesComputers`); false while the list loads. */
export function useNamesComputers(): boolean {
  return namesComputers(useMachines(useOrgId()).data);
}

/** The signed-in person's id (null while it loads). */
export function useMeId(): string | null {
  return useMe().data?.user.id ?? null;
}

/** The signed-in person's @handle in this organization, lower-cased (null while it loads). */
export function useMyHandle(): string | null {
  const meId = useMeId();
  const members = useMembers(useOrgId());
  return members.data?.find((m) => m.userId === meId)?.handle?.toLowerCase() || null;
}

export interface Directory {
  agents: Agent[];
  agentById: Map<string, Agent>;
  /** The team's agent, or one no longer in it (archived or deleted): what it left still names it. */
  anyAgent: (id: string) => Agent | undefined;
  memberById: Map<string, Member>;
  /** People by lower-cased @handle. */
  memberByHandle: Map<string, Member>;
  loading: boolean;
  /** A person's or an agent's name ("" when unknown). */
  nameOf: (who: { type: string; id: string | null } | null | undefined) => string;
}

/** Agents and people of the organization, by id. `agents` is what lists and pickers offer (`listed`); the lookups
 * also resolve an agent unlisted to me, whose messages and public card still show. */
export function useDirectory(): Directory {
  const orgId = useOrgId();
  const agents = useAllAgents(orgId);
  const former = useFormerAgents(orgId);
  const members = useMembers(orgId);
  return useMemo(() => {
    // Every name in display case where it shows ("junin", "JUNIN" → "Junin"); what is stored stays as typed.
    const shown = (agents.data ?? []).map((a) => {
      const name = displayCase(a.name);
      return name === a.name ? a : { ...a, name };
    });
    const agentById = new Map(shown.map((a) => [a.id, a]));
    const gone = formerById(former.data);
    const anyAgent = (id: string) => agentById.get(id) ?? gone.get(id);
    const memberById = new Map((members.data ?? []).map((m) => [m.userId, m]));
    const memberByHandle = new Map(
      (members.data ?? []).filter((m) => m.handle).map((m) => [m.handle.toLowerCase(), m]),
    );
    return {
      agents: shown.filter((a) => a.listed !== false),
      agentById,
      anyAgent,
      memberById,
      memberByHandle,
      loading: agents.isLoading || members.isLoading,
      nameOf: (who) => {
        if (!who?.id) return "";
        return who.type === "agent" ? (anyAgent(who.id)?.name ?? "") : (memberById.get(who.id)?.name ?? "");
      },
    };
  }, [agents.data, former.data, members.data, agents.isLoading, members.isLoading]);
}

/** Toasts and other places that only know an agent's id draw it from these looks (once, at the app's root). */
export function useRememberAgentLooks() {
  const agents = useAllAgents(useOrgId());
  useEffect(() => {
    if (agents.data) rememberAgentLooks(agents.data.map((a) => ({ id: a.id, ...agentLook(a) })));
  }, [agents.data]);
}

/** The organization's WebSocket (null until it opens). */
export function useConnection(): RealtimeConnection | null {
  return useRealtime().connection;
}

/** Theme colors by token name (`bg`, `raised`, `sunken`, `line`, `ink`, `muted`, `faint`, `agent`, `danger`…). */
export function useColors() {
  return useTheme().colors;
}

/** The formats `useWhen` writes times in, for one language. */
interface WhenFormats {
  time: Intl.DateTimeFormat;
  weekday: Intl.DateTimeFormat;
  date: Intl.DateTimeFormat;
  day: Intl.DateTimeFormat;
}

/**
 * Made once per language and kept: a format is costly to build (it reads the language's data), and every row of a
 * list asks for its time through `useWhen`.
 */
const whenFormats = new Map<string, WhenFormats>();

function whenFormatsOf(locale: string): WhenFormats {
  let formats = whenFormats.get(locale);
  if (!formats) {
    formats = {
      time: new Intl.DateTimeFormat(locale, { hour: clockHour(locale), minute: "2-digit" }),
      weekday: new Intl.DateTimeFormat(locale, { weekday: "short" }),
      date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }),
      day: new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }),
    };
    whenFormats.set(locale, formats);
  }
  return formats;
}

/** Times as the lists say them: "9:41" today, "Ontem", "seg", "12 out". */
export function useWhen() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language || "en";
  return useMemo(() => {
    const formats = whenFormatsOf(locale);
    const time = (iso: string) => formats.time.format(new Date(iso));
    const short = (iso: string) => {
      switch (whenKind(iso)) {
        case "time":
          return time(iso);
        case "yesterday":
          return t("mobile.time.yesterday");
        case "weekday":
          return formats.weekday.format(new Date(iso)).replace(".", "");
        case "date":
          return formats.date.format(new Date(iso)).replace(".", "");
      }
    };
    const day = (iso: string) => {
      const d = daysAgo(iso);
      if (d <= 0) return t("mobile.time.today");
      if (d === 1) return t("mobile.time.yesterday");
      return formats.day.format(new Date(iso));
    };
    return { time, short, day, locale };
  }, [t, locale]);
}

/**
 * The current time, refreshed every `ms` (fuses, "expira em", clocks). A new `ms` reads it afresh in the render that
 * asks for it (`pacedClock`), so that render never shows the old pace's time.
 */
export function useNow(ms = 30_000): number {
  const [clock, setClock] = useState<PacedClock>(() => ({ every: ms, now: Date.now() }));
  const paced = pacedClock(clock, ms, Date.now());
  if (paced !== clock) setClock(paced);
  useEffect(() => {
    const timer = setInterval(() => setClock({ every: ms, now: Date.now() }), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return paced.now;
}

/**
 * Pull to refresh that spins only for the person's own pull. Driving `RefreshControl` from a query's
 * `isRefetching` made every background refetch (realtime, polling, focus) start the spinner from code,
 * and on iOS that moves the scroll view by the spinner's height without counting the native header's
 * inset: the content slid up under the large title.
 */
export function usePullRefresh(refetch: () => Promise<unknown>): { refreshing: boolean; onRefresh: () => void } {
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(refetch);
  useEffect(() => {
    latest.current = refetch;
  });
  const onRefresh = useCallback(() => {
    // One light tap on the frame the pull catches (the spinner locks in), as the system's own lists do: the release
    // is felt as well as seen.
    haptics.light();
    setRefreshing(true);
    void Promise.resolve()
      .then(() => latest.current())
      .catch(() => undefined)
      .finally(() => setRefreshing(false));
  }, []);
  return { refreshing, onRefresh };
}

/** A failed request's toast: its reason in the person's words (`errorText`), never a bare "try again". */
export function useErrorToast() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  return useCallback(
    (error: unknown) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
    [t, i18n.language, toast],
  );
}
