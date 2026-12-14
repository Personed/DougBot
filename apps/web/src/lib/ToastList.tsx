import { splitAtNames } from "@talos/client/lib/text";
import { codeAndBold, Icon } from "@talos/ui/boot";
import { lazy, Suspense } from "react";
import type { Toast, ToastStore } from "./toast";

const LazyAgentWho = lazy(() => import("@/components/AgentAvatar").then((m) => ({ default: m.AgentWho })));

function ToastWords({ toast }: { toast: Toast }) {
  const who = toast.who;
  if (!who) return <>{codeAndBold(toast.text)}</>;
  return (
    <>
      {splitAtNames(toast.text, [who.name]).map((part, i) =>
        typeof part === "string" ? (
          codeAndBold(part, `w${i}`)
        ) : (
          <Suspense key="who" fallback={who.name}>
            <LazyAgentWho name={who.name} appearance={who.appearance} />
          </Suspense>
        ),
      )}
    </>
  );
}

/** Lazily loaded toast item renderer so empty boot never bundles Icon/codeAndBold/AgentWho. */
export function ToastList({ toasts, store, closeLabel }: { toasts: Toast[]; store: ToastStore; closeLabel: string }) {
  return (
    <>
      {toasts.map((toast) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: hover/focus pauses auto-dismiss while reading.
        <div
          key={toast.id}
          className={`ac-toast ac-toast--${toast.tone}`}
          role={toast.tone === "error" || toast.tone === "warning" ? "alert" : "status"}
          aria-live={toast.tone === "error" || toast.tone === "warning" ? "assertive" : "polite"}
          data-leaving={toast.leaving || undefined}
          onPointerEnter={() => store.pause(toast.id)}
          onPointerLeave={() => store.resume(toast.id)}
          onFocus={() => store.pause(toast.id)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) store.resume(toast.id);
          }}
        >
          {/* The tone's own mark in a round tile of its colour (the vidro toast, 24 November 2026). */}
          <span className="ac-toast__badge" aria-hidden="true">
            <Icon
              name={
                toast.tone === "error" || toast.tone === "warning" ? "alert" : toast.tone === "info" ? "info" : "check"
              }
              size={16}
            />
          </span>
          {/* Actions that don't fit beside the words go under them, the × stays beside the first line. */}
          <span className="ac-actline">
            <span className="ac-toast__text">
              {toast.detail ? (
                <>
                  <b className="ac-toast__title">
                    <ToastWords toast={toast} />
                  </b>
                  <small className="ac-toast__detail">{codeAndBold(toast.detail)}</small>
                </>
              ) : (
                <ToastWords toast={toast} />
              )}
            </span>
            {toast.actions?.length ? (
              <span className="ac-toast__acts ac-acts">
                {toast.actions.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className="ac-btn ac-btn--ghost ac-btn--sm"
                    onClick={() => {
                      action.run();
                      store.dismiss(toast.id);
                    }}
                  >
                    {action.label}
                  </button>
                ))}
              </span>
            ) : null}
          </span>
          <button
            type="button"
            className="ac-btn ac-btn--ghost ac-btn--sm ac-btn--icon ac-toast__close"
            aria-label={closeLabel}
            onClick={() => store.dismiss(toast.id)}
          >
            <Icon name="close" size={16} />
          </button>
          {/* How long it stays: a thin line along its foot that runs out as it goes. */}
          {!toast.leaving && (
            <span
              className="ac-toast__timer"
              aria-hidden="true"
              style={{ animationDuration: `${toast.duration ?? 6000}ms` }}
            />
          )}
        </div>
      ))}
    </>
  );
}
