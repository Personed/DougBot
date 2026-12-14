import type { Routine } from "@talos/client";
import { useMailAccounts, useRoutineAction } from "@talos/client";
import { cronSentence } from "@talos/client/lib/cron-words";
import { errorText } from "@talos/client/lib/errors";
import { toYmd } from "@talos/client/lib/format";
import { type RoutineFix, routineChannelOf } from "@talos/client/lib/routine-view";
import { browserTimezone, onceParts, timezoneName } from "@talos/client/lib/routines";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { connectorWhen } from "@/components/ConnectorTrigger";
import { emailWhen } from "@/components/EmailTrigger";
import { useOrg } from "@/components/org-context";
import { fromApiRule, ruleSentence } from "@/lib/recurrence";
import { useToast } from "@/lib/toast";

/** A run of it is working now (Parar stops it). */
export const isRunning = (r: Routine) => r.state === "running";
/** A run of it is at work: working, waiting for a person or its computer, or paused near its plan's limit. */
const isAtWork = (r: Routine) =>
  isRunning(r) || r.state === "waiting_person" || r.state === "waiting_computer" || r.state === "usage_paused";
/** A one-off that already fired (or was cancelled): no switch, no "Rodar agora", nothing left to run. */
export const hasFired = (r: Routine) => r.trigger.type === "once" && !r.active;
/** A one-off that fired and whose run ended: shown muted, under "Concluídos" (while its run works, it is live). */
export const isDoneOnce = (r: Routine) => hasFired(r) && !isAtWork(r);

/** "Quando" in words, in the routine's zone (the zone shows only when it isn't mine). */
export function useWhen(hasEmail = true) {
  const { t, i18n } = useTranslation();
  const { me, org } = useOrg();
  const actors = useActors();
  const mailboxes = useMailAccounts(org.id, hasEmail).data;
  const myZone = actors.dir.memberById.get(me.user.id)?.timezone || browserTimezone() || "UTC";
  const language = i18n.language;
  const today = toYmd(new Date());
  return useMemo(() => {
    const labels = new WeakMap<Routine["trigger"], string>();
    const describe = (routine: Routine) => {
      const { trigger } = routine;
      if (trigger.type === "email") return emailWhen(t, routine, mailboxes);
      if (trigger.type === "connector") return connectorWhen(t, routine);
      if (trigger.type === "webhook") return t("routines.webhook.when");
      if (trigger.type === "event") return t(`routines.event.${trigger.event}`);
      const zone = trigger.timezone || "UTC";
      const zoneNote = zone !== myZone ? ` (${timezoneName(zone, language)})` : "";
      if (trigger.type === "once")
        return t("routines.once", { ...onceParts(language, trigger.at, zone), zone: zoneNote });
      const schedule = trigger.rule
        ? ruleSentence(t, language, fromApiRule(trigger.rule, today), new Date(), false)
        : cronSentence(t, trigger.cron);
      return `${schedule}${zoneNote}`;
    };
    return (routine: Routine) => {
      const label = labels.get(routine.trigger);
      if (label !== undefined) return label;
      const value = describe(routine);
      labels.set(routine.trigger, value);
      return value;
    };
  }, [language, mailboxes, myZone, t, today]);
}

export function routineTitle(r: Pick<Routine, "name" | "prompt">) {
  const name = r.name.trim();
  if (name !== (r.prompt ?? "").trim() && name.length <= 80) return name;
  const first = (name.split("\n")[0] ?? name).trim();
  if (first.length <= 60) return first;
  const cut = first.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).trimEnd()}…`;
}

/** Pause, resume, run, stop, the one-tap fixes and delete: one place for the toasts they say. */
export function useRoutineControls(r: Routine) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  const running = isRunning(r);
  return {
    action,
    setActive: (active: boolean, onDone?: () => void) =>
      action.mutate(
        { type: "active", id: r.id, active },
        {
          onSuccess: () => {
            toast.show(
              t(active ? "routines.resumedToast" : running ? "routines.pausedRunningToast" : "routines.pausedToast"),
            );
            onDone?.();
          },
        },
      ),
    run: () => action.mutate({ type: "run", id: r.id }),
    stop: () =>
      action.mutate(
        { type: "stop", id: r.id },
        {
          onSuccess: () =>
            toast.show(t(r.state === "usage_paused" ? "routines.usagePause.canceledToast" : "routines.stoppedToast")),
        },
      ),
    continueUsage: () =>
      action.mutate(
        { type: "continueUsage", id: r.id },
        {
          onSuccess: (saved) =>
            (saved as Routine).state !== "usage_paused" && toast.show(t("routines.usagePause.continuedToast")),
          onError: (error) => toast.show(errorText(t, error), "error"),
        },
      ),
    fix: (fix: RoutineFix) => {
      const channelId = routineChannelOf(r.target);
      if (fix === "add_agent" && channelId)
        action.mutate(
          { type: "addAgent", id: r.id, agentId: r.agentId, channelId },
          {
            onSuccess: () =>
              toast.show(t("routines.fix.addedToast", { name: actors.name({ type: "agent", id: r.agentId }) })),
          },
        );
      else if (fix === "take_over")
        action.mutate({ type: "takeOver", id: r.id }, { onSuccess: () => toast.show(t("routines.fix.takenToast")) });
      else
        action.mutate(
          { type: "active", id: r.id, active: true },
          { onSuccess: () => toast.show(t("routines.resumedToast")) },
        );
    },
  };
}
