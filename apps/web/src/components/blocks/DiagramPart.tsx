import { type DiagramChange, useArtifact, type useBlockValues } from "@talos/client";
import { ErrorBoundary } from "@talos/client/lib/error-boundary";
import { sendWaits } from "@talos/client/lib/error-checks";
import { Button, Field, Input } from "@talos/ui";
import type { BlockViewPart } from "@talos/ui/blocks/spec";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

const Drawing = lazy(() => import("./DiagramDrawing"));
const CanvasMini = lazy(() => import("../live/canvas/CanvasMini").then(({ CanvasMini }) => ({ default: CanvasMini })));
const FlowReview = lazy(() => import("./DiagramFlowReview"));
const nothing = () => null;

export function DiagramPart({
  part,
  values,
  oldVersion,
}: {
  part: Extract<BlockViewPart, { kind: "diagram" }>;
  values: ReturnType<typeof useBlockValues>;
  oldVersion: boolean;
}) {
  const label = useId();
  const org = useOrg().org;
  const { i18n } = useTranslation();
  const pt = i18n.language.startsWith("pt");
  const say = (br: string, en: string) => (pt ? br : en);
  const navigate = useNavigate();
  const [selected, select] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, showError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const working = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const nodeButtons = useRef(new Map<string, HTMLButtonElement>());
  const canvasId = !oldVersion ? part.canvasId : undefined;
  const canvas = useArtifact(org.id, canvasId ?? null);
  // A network/proxy failure doesn't erase the canvas this card already drew; the server's own refusal does.
  const gone = canvas.isError && !sendWaits(canvas.error);
  const preview = !gone && canvas.data?.content.kind === "canvas" ? canvas.data.content.preview : null;
  const selectedNode = part.diagram.nodes.find(({ id }) => id === selected);
  const mayEdit = !oldVersion && values.loaded && org.permissions?.includes("post") && !part.canvasId;
  const editingDiagram = mayEdit && editing;
  const focusNode = (id: string) => (nodeButtons.current.get(id) ?? heading.current)?.focus({ preventScroll: true });
  const commit = async (change?: DiagramChange) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    showError(false);
    try {
      const fileId = part.canvasId
        ? (await canvas.refetch({ throwOnError: true })).data?.id
        : await values.diagram(part.diagram.name, change);
      if (fileId) await navigate({ to: "/org/$orgId/drive/$fileId", params: { orgId: org.id, fileId } });
    } catch {
      showError(true);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return (
    <section className="spec-diagram" aria-labelledby={label}>
      <h3 className="spec-block__heading" id={label} ref={heading} tabIndex={-1}>
        {part.diagram.label}
      </h3>
      <p className="spec-block__text">{part.diagram.description}</p>
      {oldVersion && (
        <p className="spec-block__note">{say("Versão anterior · somente leitura", "Older version · read-only")}</p>
      )}
      {mayEdit && (
        <div className="ac-acts">
          <Button size="sm" variant="ghost" aria-expanded={review} onClick={() => setReview(!review)}>
            {say("Revisar fluxo", "Review flow")}
          </Button>
          <Button size="sm" variant="ghost" aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {say("Editar diagrama", "Edit diagram")}
          </Button>
        </div>
      )}
      {mayEdit && review && (
        <Suspense fallback={null}>
          <FlowReview
            key={JSON.stringify([org.id, values.artifactId, values.version, values.rev, part.diagram.name])}
            showDrawing={!editingDiagram}
            orgId={org.id}
            artifactId={values.artifactId}
            version={values.version}
            rev={values.rev}
            diagram={part.diagram}
            pt={pt}
          />
        </Suspense>
      )}
      {canvasId ? (
        preview ? (
          <>
            <ErrorBoundary fallback={nothing}>
              <Suspense fallback={null}>
                <div className="spec-diagram__canvas">
                  <CanvasMini preview={preview} fileId={canvasId} />
                </div>
              </Suspense>
            </ErrorBoundary>
            <ul className="spec-block__list">
              {preview.shapes.map(({ id, text }) => text && <li key={id}>{text}</li>)}
            </ul>
          </>
        ) : (
          canvas.isError && (
            <p className="spec-block__note" role="status">
              {say("Não foi possível carregar a prévia do canvas.", "Could not load the canvas preview.")}
            </p>
          )
        )
      ) : (
        <>
          {(!mayEdit || !review || editingDiagram) && (
            <ErrorBoundary fallback={nothing}>
              <Suspense fallback={null}>
                <Drawing
                  diagram={part.diagram}
                  onMove={
                    editingDiagram
                      ? (node, x, y) => {
                          select(node.id);
                          void commit({ type: "node", id: node.id, expected: node.rev, x, y });
                        }
                      : undefined
                  }
                />
              </Suspense>
            </ErrorBoundary>
          )}
          <ol className="spec-block__list">
            {part.reading.nodes.map(({ id, text }) => (
              <li key={id}>
                {editingDiagram ? (
                  <Button
                    ref={(el) => {
                      if (el) nodeButtons.current.set(id, el);
                      else nodeButtons.current.delete(id);
                    }}
                    size="sm"
                    variant="ghost"
                    aria-pressed={selected === id}
                    onClick={() => select(id)}
                  >
                    {text.replace(/^\d+\. /, "")}
                  </Button>
                ) : (
                  text.replace(/^\d+\. /, "")
                )}
              </li>
            ))}
          </ol>
          {part.reading.edges.length > 0 && (
            <ul className="spec-block__list">
              {part.reading.edges.map(({ id, text }) => (
                <li key={id}>
                  {text}{" "}
                  {editingDiagram && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void commit({ type: "edge", id, expected: values.rev, remove: true })}
                    >
                      {say("Remover conexão", "Remove connection")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {editingDiagram && selectedNode && (
        <form
          key={`${selectedNode.id}@${selectedNode.rev}`}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            focusNode(selectedNode.id);
            void commit({
              type: "node",
              id: selectedNode.id,
              expected: selectedNode.rev,
              x: Number(data.get("x")),
              y: Number(data.get("y")),
              label: String(data.get("label")),
            });
          }}
        >
          <Field label={say("Nome da etapa", "Step name")}>
            <Input name="label" defaultValue={selectedNode.label} required maxLength={80} />
          </Field>
          <Field label={say("Posição horizontal (0–100)", "Horizontal position (0–100)")}>
            <Input type="number" required name="x" min={0} max={100} step="any" defaultValue={selectedNode.x} />
          </Field>
          <Field label={say("Posição vertical (0–100)", "Vertical position (0–100)")}>
            <Input type="number" required name="y" min={0} max={100} step="any" defaultValue={selectedNode.y} />
          </Field>
          <div className="ac-acts">
            <Button type="submit" size="sm" disabled={busy}>
              {say("Salvar etapa", "Save step")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                heading.current?.focus({ preventScroll: true });
                void commit({ type: "node", id: selectedNode.id, expected: selectedNode.rev, remove: true });
              }}
            >
              {say("Remover etapa", "Remove step")}
            </Button>
          </div>
        </form>
      )}
      {editingDiagram && selectedNode && part.diagram.nodes.length > 1 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const to = part.diagram.nodes[Number(data.get("destination")) - 1]?.id;
            if (!to) return;
            void commit({
              type: "edge",
              id: `e${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`,
              expected: values.rev,
              from: selectedNode.id,
              to,
              label: String(data.get("connection")),
            });
          }}
        >
          <Field label={say("Número da etapa de destino", "Destination step number")}>
            <Input type="number" name="destination" min={1} max={part.diagram.nodes.length} required />
          </Field>
          <Field label={say("Nome da conexão", "Connection name")}>
            <Input name="connection" maxLength={80} required />
          </Field>
          <Button type="submit" size="sm" disabled={busy}>
            {say("Conectar", "Connect")}
          </Button>
        </form>
      )}
      {error && (
        <p className="spec-block__note" role="alert">
          {say(
            "Não foi possível atualizar. Confira o acesso ou tente de novo com a versão atual.",
            "Could not update. Check your access or try again with the current version.",
          )}
        </p>
      )}
      {((canvasId && !gone) || (mayEdit && org.permissions?.includes("upload_files"))) && (
        <div className="ac-acts">
          <Button size="sm" disabled={busy} onClick={() => void commit()}>
            {say("Abrir no canvas", "Open in canvas")}
          </Button>
        </div>
      )}
    </section>
  );
}
