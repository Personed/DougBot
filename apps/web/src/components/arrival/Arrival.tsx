import { useAiStatus } from "@talos/client";
import { teamThinks } from "@talos/client/lib/no-ai";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { useConnectAi, useMayConnectAi } from "@/components/ConnectAi";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { ARRIVAL_BETA_ONLY, ARRIVAL_PARAM } from "@/lib/arrival";
import { focusArrivalBox, wroteOnArrival } from "@/lib/arrival-typing";
import { dougMomentNow, subscribeDougMoment } from "@/lib/doug-moments";
import { useOpenParam } from "@/lib/open-param";

const LazyBetaDialog = lazy(() => import("./BetaDialog").then((m) => ({ default: m.BetaDialog })));

/**
 * Right after the onboarding (ADR 0160): the beta notice, then Connect an AI with the team on its stage, for a
 * person who has an AI to connect while some agent has none. Asked for by the address, once: the mark is dropped as
 * it opens, so a reload or Back shows neither again. `?arrival=beta` is the notice alone: the onboarding already
 * asked for the AI in its own step, or the plan was left for later and its row leads the right hand's card (ADR 0162).
 *
 * It never takes the keyboard from someone writing (addendum 2026-12-03): it waits for the "workspace ready" curtain to
 * go (a dialog under it would swallow keys nobody sees), is left out for a person already writing, and a character typed
 * into it closes it and lands in the message box, which also gets the cursor back when it closes.
 */
export function Arrival() {
  const { org } = useOrg();
  const [asked, clear] = useOpenParam(ARRIVAL_PARAM);
  // The value it was asked with, kept once the address drops it; null: nothing to show.
  const [beta, setBeta] = useState<string | null>(null);
  const connect = useConnectAi();
  const mayConnect = useMayConnectAi();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const covered = useSyncExternalStore(subscribeDougMoment, dougMomentNow, dougMomentNow)?.kind === "ready";
  // On screen: decided once, as the curtain goes (or at once without one).
  const [shown, setShown] = useState(false);
  const close = () => {
    setBeta(null);
    // After the dialog's own focus return, so the box keeps it: Enter sends what is there.
    setTimeout(focusArrivalBox, 50);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: decided once per arrival, as the page shows
  useEffect(() => {
    if (beta === null || covered || shown) return;
    if (wroteOnArrival()) close();
    else setShown(true);
  }, [beta, covered]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per link
  useEffect(() => {
    if (asked === null) return;
    setBeta(asked);
    clear(null);
  }, [asked]);
  if (beta === null || !shown) return null;
  // Every agent already thinks (a workspace joined with its AI in place): nothing to connect.
  const allThink =
    teamThinks(
      dir.agents.map((a) => a.id),
      status.data,
    ) === true;
  return (
    <Suspense fallback={null}>
      <LazyBetaDialog
        onWrite={close}
        onContinue={() => {
          const was = beta;
          close();
          if (was !== ARRIVAL_BETA_ONLY && mayConnect && !allThink) connect?.open({ arrival: true });
        }}
      />
    </Suspense>
  );
}
