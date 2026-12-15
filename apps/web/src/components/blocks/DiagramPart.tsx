import { ErrorBoundary } from "@talos/client/lib/error-boundary";
import type { BlockViewPart } from "@talos/ui/blocks/spec";
import { lazy, Suspense, useId } from "react";

const Drawing = lazy(() => import("./DiagramDrawing"));
const nothing = () => null;

export function DiagramPart({ part }: { part: Extract<BlockViewPart, { kind: "diagram" }> }) {
  const label = useId();
  return (
    <section className="spec-diagram" aria-labelledby={label}>
      <h3 className="spec-block__heading" id={label}>
        {part.diagram.label}
      </h3>
      <p className="spec-block__text">{part.diagram.description}</p>
      <ErrorBoundary fallback={nothing}>
        <Suspense fallback={null}>
          <Drawing diagram={part.diagram} />
        </Suspense>
      </ErrorBoundary>
      <ul className="spec-block__list">
        {part.reading.nodes.map(({ id, text }) => (
          <li key={id}>{text}</li>
        ))}
      </ul>
      {part.reading.edges.length > 0 && (
        <ol className="spec-block__list">
          {part.reading.edges.map(({ id, text }) => (
            <li key={id}>{text}</li>
          ))}
        </ol>
      )}
    </section>
  );
}
