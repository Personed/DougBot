import { Button, Dialog, DialogBody, DialogFooter, Icon, type IconName } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { storage } from "@/lib/storage";

/*
 * `/reportabug`'s first-visit tour (docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"): a partner developer
 * who just came in reads, in five steps, how the page works: what the agent does, how to tell it a bug (words,
 * pictures, a recording of the screen, a voice message), the proof it sends back, the pull requests and what runs
 * where, and the sessions. Seen once per browser (a per-viewer convenience); the header's "?" opens it again.
 */

const SEEN_KEY = "talos.reportabug.tour";

const STEPS: { key: "welcome" | "tell" | "proof" | "pulls" | "sessions"; icon: IconName }[] = [
  { key: "welcome", icon: "agent" },
  { key: "tell", icon: "attach" },
  { key: "proof", icon: "image" },
  { key: "pulls", icon: "pullRequest" },
  { key: "sessions", icon: "pen" },
];

/** Whether the tour shows: on its own the first time a member opens the page, and whenever asked. */
export function useTour(member: boolean) {
  const [asked, setAsked] = useState(false);
  const [seen, setSeen] = useState(() => storage.get(SEEN_KEY) === "1");
  return {
    open: asked || (member && !seen),
    show: () => setAsked(true),
    done: () => {
      storage.set(SEEN_KEY, "1");
      setSeen(true);
      setAsked(false);
    },
  };
}

export function ReportTour({ agentName, onClose }: { agentName: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const current = STEPS[step] ?? STEPS[0];
  if (!current) return null;
  const last = step === STEPS.length - 1;
  const points = (["p1", "p2", "p3"] as const).map((p) => t(`bugReport.tour.${current.key}.${p}`, { name: agentName }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(`bugReport.tour.${current.key}.title`, { name: agentName })}
      closeLabel={t("bugReport.tour.skip")}
      width={480}
      className="t3-tour"
      leading={
        <span className="t3-tour__icon" aria-hidden="true">
          <Icon name={current.icon} size={20} />
        </span>
      }
    >
      <DialogBody>
        <p className="t3-tour__lead">{t(`bugReport.tour.${current.key}.text`, { name: agentName })}</p>
        <ul className="t3-tour__points">
          {points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </DialogBody>
      <DialogFooter
        note={
          <span
            className="t3-tour__dots"
            role="img"
            aria-label={t("bugReport.tour.step", { n: step + 1, total: STEPS.length })}
          >
            {STEPS.map((s, i) => (
              <span key={s.key} data-on={i === step || undefined} />
            ))}
          </span>
        }
      >
        {step > 0 && (
          <Button type="button" variant="ghost" onClick={() => setStep(step - 1)}>
            {t("bugReport.tour.back")}
          </Button>
        )}
        <Button type="button" variant="primary" onClick={() => (last ? onClose() : setStep(step + 1))}>
          {t(last ? "bugReport.tour.done" : "bugReport.tour.next")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
