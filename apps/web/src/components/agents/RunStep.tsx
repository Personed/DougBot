import type { ToolState } from "@talos/client/lib/work";
import { Icon } from "@talos/ui";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";

const Result = lazy(() => import("./RunStepMotion"));

export function RunStep({
  state,
  title,
  result,
  duration,
  details,
}: {
  state: ToolState;
  title: string;
  result: string | null;
  duration: string | null;
  details: string;
}) {
  const { i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const status = i18n.language.startsWith("pt")
    ? { run: "Em andamento", done: "Concluído", fail: "Falhou", stop: "Interrompido" }
    : { run: "Running", done: "Completed", fail: "Failed", stop: "Stopped" };
  return (
    <li className="vd-timeline__step vd-timeline__tool" data-state={state}>
      <span className="vd-timeline__dot" aria-hidden="true">
        {state === "done" && <Icon name="check" size={14} />}
        {state === "fail" && <Icon name="close" size={14} />}
      </span>
      <div className="vd-timeline__text">
        <span>{title}</span>
        <small>
          {status[state]}
          {duration ? ` · ${duration}` : ""}
        </small>
        {result && (
          <details onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary>{details}</summary>
            {open && (
              <Suspense fallback={<p>{result}</p>}>
                <Result>{result}</Result>
              </Suspense>
            )}
          </details>
        )}
      </div>
    </li>
  );
}
