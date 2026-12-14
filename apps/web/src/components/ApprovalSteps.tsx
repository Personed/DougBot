import type { Approval } from "@talos/client";
import { editableOf } from "@talos/client/lib/approval-draft";
import { Button } from "@talos/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import "./approval-draft.css";

/**
 * Several outbound messages waiting on one card are read one at a time (docs/adr/doug-0131-editable-approval-drafts.md):
 * "1 de 3", "Anterior" and "Próximo" over the one shown, each with its own words, edits and decision. The card's other
 * requests keep their rows around them, in the order the agent asked, and its footer still decides them all.
 */
export function draftSteps(items: Approval[], already: boolean) {
  const drafts = items.filter((a) => editableOf(a));
  // A card that was stepping keeps its place while one message is left.
  if (drafts.length < (already ? 1 : 2)) return null;
  const ids = new Set(drafts.map((a) => a.id));
  const at = items.findIndex((a) => ids.has(a.id));
  return { drafts, before: items.slice(0, at), after: items.slice(at).filter((a) => !ids.has(a.id)) };
}

/** The row that steps through `drafts`; `children` draws the one shown. */
export function DraftSteps({ drafts, children }: { drafts: Approval[]; children: (shown: Approval) => ReactNode }) {
  const { t } = useTranslation();
  // The one shown is kept by its id. Once it is decided, the one that took its place shows.
  const [step, setStep] = useState<{ id: string | null; at: number }>({ id: null, at: 0 });
  const found = drafts.findIndex((a) => a.id === step.id);
  const at = found >= 0 ? found : Math.min(step.at, drafts.length - 1);
  const shown = drafts[at];
  // Kept as it is read, so a decision elsewhere on the card doesn't move the reader.
  if (shown && (shown.id !== step.id || at !== step.at)) setStep({ id: shown.id, at });
  if (!shown) return null;
  const go = (to: number) => setStep({ id: drafts[to]?.id ?? null, at: to });
  return (
    <li className="rq__steps">
      {drafts.length > 1 && (
        <nav className="rq__steps-nav" aria-label={t("approval.draft.steps")}>
          <span className="rq__steps-at" aria-live="polite">
            {t("approval.draft.position", { n: at + 1, total: drafts.length })}
          </span>
          <span className="rq__steps-go">
            <Button size="sm" disabled={at === 0} onClick={() => go(at - 1)}>
              {t("approval.draft.previous")}
            </Button>
            <Button size="sm" disabled={at === drafts.length - 1} onClick={() => go(at + 1)}>
              {t("approval.draft.next")}
            </Button>
          </span>
        </nav>
      )}
      <ul className="rq__steps-one">{children(shown)}</ul>
    </li>
  );
}
