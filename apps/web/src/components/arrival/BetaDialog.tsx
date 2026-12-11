import { useAuthConfig } from "@talos/client";
import { rightHandOf, sceneTeam } from "@talos/client/lib/right-hand";
import { Button, Dialog, DialogBody, DialogFooter, Icon, type IconName } from "@talos/ui";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { typeAhead, writes } from "@/lib/arrival-typing";
import { TeamScene } from "./TeamScene";
import "./arrival.css";

const POINTS: readonly { icon: IconName; key: "weekly" | "fails" | "feedback" }[] = [
  { icon: "bolt", key: "weekly" },
  { icon: "alert", key: "fails" },
  { icon: "message", key: "feedback" },
];

/**
 * The beta notice (ADR 0160), once, right after the onboarding: the product is in beta, what that means, and, where
 * this server takes feedback, that it counts. Every way out goes on (`onContinue`): there is nothing to refuse.
 */
export function BetaDialog({ onContinue, onWrite }: { onContinue: () => void; onWrite: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const feedback = useAuthConfig().data?.feedback === true;
  const lead = rightHandOf(dir.agents);
  const go = useRef<HTMLButtonElement>(null);
  // Someone who starts writing is writing to the conversation: the character lands in its box and the notice goes.
  // Space and Enter stay the button's.
  const write = useRef(onWrite);
  write.current = onWrite;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!writes(e) || e.key === " ") return;
      e.preventDefault();
      e.stopPropagation();
      typeAhead(e.key);
      write.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onContinue()}
      title={t("arrival.beta.title")}
      closeLabel={t("common.close")}
      width={480}
      bare
      // Enter goes on: the dialog starts on its one action.
      initialFocus={go}
      className="arrival arrival-beta"
    >
      <div className="arrival-hero">
        <TeamScene agents={sceneTeam(dir.agents, lead)} lead={lead?.id} />
        <span className="arrival-beta__word" aria-hidden="true">
          {t("arrival.beta.word")}
        </span>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          className="arrival-hero__close"
          aria-label={t("common.close")}
          onClick={onContinue}
        />
      </div>
      {/* The dialog's name is its hidden title; this is the same sentence, drawn. */}
      <div className="arrival-lede">
        <p className="arrival-lede__title" aria-hidden="true">
          {t("arrival.beta.title")}
        </p>
        <p className="arrival-lede__text">{t("arrival.beta.text")}</p>
      </div>
      <DialogBody>
        <ul className="arrival-points">
          {/* Asking for feedback only where there is a form to send it. */}
          {POINTS.filter((p) => feedback || p.key !== "feedback").map((p) => (
            <li key={p.key} className="ac-iconline">
              <Icon name={p.icon} />
              <div>
                <b>{t(`arrival.beta.${p.key}.title`)}</b>
                <span>{t(`arrival.beta.${p.key}.text`)}</span>
              </div>
            </li>
          ))}
        </ul>
      </DialogBody>
      <DialogFooter>
        <Button ref={go} variant="primary" kbd={["↵"]} onClick={onContinue}>
          {t("common.continue")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
