import type { WorkTone } from "@talos/client/lib/long-work";
import { Icon, type IconName, Spinner } from "@talos/ui";
import { type ReactNode, useState } from "react";
import "./reply-card.css";

/**
 * Long work under an agent's reply (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-11-27): one
 * discreet card. Its head says how it stands ("Em segundo plano", "Pronto em 7 min") with the time on the right
 * ("faltam ~8 min", "Tarefa #97 fechada"); a thin bar while something says how far it is; the step it is on and when
 * the next update comes; what it delivered; then one row: "Passos" (opening the steps in the card), the actions, and
 * Parar, always in sight while it works. `replyLook` (`@talos/client/lib/reply-details`) decides when a reply gets it.
 */
export function ReplyCard({
  tone,
  title,
  side,
  progress,
  step,
  next,
  stepsLabel,
  steps,
  chips,
  actions,
}: {
  tone: WorkTone;
  title: string;
  side?: ReactNode;
  /** 0 to 1; null: no bar. */
  progress?: number | null;
  step?: string | null;
  next?: string | null;
  /** "Passos · 1 de 4": the toggle of `steps`. Without it, no toggle. */
  stepsLabel?: string | null;
  /** What "Passos" opens: the plan, or the run's own steps. */
  steps?: ReactNode;
  /** What it delivered (`ProofLine`'s chips). */
  chips?: ReactNode;
  /** The row's actions, after the toggle, on its right (`ReplyCardAction`). */
  actions?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const sub = [step, next].filter(Boolean).join(" · ");
  const toggle = stepsLabel && steps;
  return (
    <section className={`reply-card reply-card--${tone}`} role="status">
      <div className="reply-card__head ac-iconline">
        <span className="reply-card__mark" aria-hidden="true">
          {tone === "working" ? <Spinner size={14} /> : <Icon name={MARKS[tone]} size={14} />}
        </span>
        <span className="reply-card__title">{title}</span>
        {side ? <span className="reply-card__side tabular">{side}</span> : null}
      </div>
      {progress != null && (
        <div
          className="reply-card__bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <span style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}
      {sub ? <p className="reply-card__sub">{sub}</p> : null}
      {chips}
      {open && toggle ? <div className="reply-card__steps">{steps}</div> : null}
      {toggle || actions ? (
        <div className="reply-card__acts">
          {toggle ? (
            <button
              type="button"
              className="reply-card__act reply-card__fold"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
              {stepsLabel}
            </button>
          ) : null}
          <span className="reply-card__grow" />
          {actions}
        </div>
      ) : null}
    </section>
  );
}

const MARKS: Record<Exclude<WorkTone, "working">, IconName> = {
  done: "check",
  failed: "alert",
  stopped: "stop",
  waiting: "clock",
  queued: "clock",
};

/** One of the card row's actions: a quiet word with its icon; `danger` for Parar, `primary` for Ver resultado. */
export function ReplyCardAction({
  icon,
  danger,
  primary,
  disabled,
  onClick,
  children,
}: {
  icon?: IconName;
  danger?: boolean;
  primary?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const cls = `reply-card__act${danger ? " reply-card__act--danger" : ""}${primary ? " reply-card__act--primary" : ""}`;
  return (
    <button type="button" className={cls} disabled={disabled} onClick={onClick}>
      {icon ? <Icon name={icon} size={14} /> : null}
      {children}
    </button>
  );
}

/**
 * A quick reply's work (option C of the same addendum): one quiet line under its words, "✓ Feito · 2 passos ›" or, at
 * work, "◌ Buscando… · passo 2 ›", opening its steps right under it. Replaces "Ver detalhes" (ADR doug-0046).
 */
export function ReplyLine({
  working,
  ended,
  label,
  children,
}: {
  working?: boolean;
  /** A run that ended badly: its count alone, no ✓ ("3 passos"). */
  ended?: boolean;
  label: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const mark = working ? <Spinner size={14} /> : ended ? null : <Icon name="check" size={14} />;
  return (
    <div className={`reply-line${working ? " reply-line--working" : ""}`}>
      {children ? (
        <button type="button" className="reply-line__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {mark ? (
            <span className="reply-line__mark" aria-hidden="true">
              {mark}
            </span>
          ) : null}
          <span className="reply-line__t">{label}</span>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} className="reply-line__chev" />
        </button>
      ) : (
        <p className="reply-line__toggle reply-line__toggle--still">
          <span className="reply-line__mark" aria-hidden="true">
            {mark}
          </span>
          <span className="reply-line__t">{label}</span>
        </p>
      )}
      {open && children ? <div className="reply-line__body">{children}</div> : null}
    </div>
  );
}
