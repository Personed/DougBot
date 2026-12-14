import type { LiveRun } from "@talos/client";
import { lowerFirst } from "@talos/client/lib/format";
import { layWords } from "@talos/client/lib/lay-words";
import { barStep } from "@talos/client/lib/work";
import type { TFunction } from "i18next";

/**
 * A run's step in lay words, as its pane titles it (`layWords`): the running call's own words when they read as a
 * person's ("Montando a planilha"), else doug-0046's simple phrase ("consultando o Planilhas Google"), never an
 * ellipsis. Lower case first (a header's line); the inline line capitalizes it.
 */
export function runStepWords(
  t: TFunction,
  run: Pick<LiveRun, "status" | "work" | "step" | "startedAt" | "workingSince">,
  locale: string,
  now = Date.now(),
  simple = true,
) {
  const call = (run.work ?? []).findLast((w) => w.kind === "call");
  const own = call?.kind === "call" && call.running ? layWords(call.detail) : null;
  if (own) return lowerFirst(own, locale);
  return barStep(t, run, locale, now, simple).replace(/…$/, "");
}
