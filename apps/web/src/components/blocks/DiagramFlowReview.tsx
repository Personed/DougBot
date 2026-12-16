import {
  type DiagramSimulationInput,
  type DiagramSimulationResult,
  useApi,
  useApproval,
  useArtifacts,
} from "@talos/client";
import { Button, Field, Input, Select } from "@talos/ui";
import type { BlockViewPart } from "@talos/ui/blocks/spec";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApprovalAsk } from "@/components/ApprovalAsk";
import { useDirectory } from "@/hooks/useDirectory";
import DiagramDrawing from "./DiagramDrawing";

const operations = [
  ["order_received", "Receber pedido", "Receive order"],
  ["read_stock", "Ler estoque", "Read stock"],
  ["stock_at_least", "Comparar estoque", "Compare stock"],
  ["draft_reply", "Preparar rascunho", "Prepare draft"],
  ["finish", "Finalizar", "Finish"],
] as const;

export default function DiagramFlowReview({
  orgId,
  artifactId,
  version,
  rev,
  diagram,
  pt,
  showDrawing,
}: {
  showDrawing: boolean;
  orgId: string;
  artifactId: string;
  version: number;
  rev: number;
  diagram: Extract<BlockViewPart, { kind: "diagram" }>["diagram"];
  pt: boolean;
}) {
  const say = (br: string, en: string) => (pt ? br : en);
  const api = useApi();
  const qc = useQueryClient();
  const directory = useDirectory(orgId);
  const [ops, setOps] = useState<Record<string, string>>({});
  const [mins, setMins] = useState<Record<string, string>>({});
  const [branches, setBranches] = useState<Record<string, boolean>>({});
  const [sampleStock, setSampleStock] = useState("12");
  const [sampleOrder, setSampleOrder] = useState("3");
  const [stockId, setStockId] = useState<string>();
  const [result, setResult] = useState<DiagramSimulationResult>();
  const queryKey = ["diagramFlowProposal", orgId, artifactId, version, rev, diagram.name];
  const saved = useQuery({
    queryKey,
    queryFn: () => api.artifacts.currentDiagramProposal(orgId, artifactId, { name: diagram.name, version, rev }),
  });
  const proposal = saved.data?.proposal;
  const routineId = proposal?.routineId;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const tables = useArtifacts(orgId, { kind: "table" }, !!result && !proposal);
  const approval = useApproval(orgId, proposal?.approvalId ?? "", !!proposal);
  const opOf = (node: (typeof diagram.nodes)[number]) =>
    ops[node.id] ??
    (node.role === "start"
      ? "order_received"
      : node.role === "end"
        ? "finish"
        : node.role === "decision"
          ? "stock_at_least"
          : "");
  const conditionEdges = diagram.edges.filter((edge) =>
    diagram.nodes.some((node) => node.id === edge.from && opOf(node) === "stock_at_least"),
  );
  const input: DiagramSimulationInput = {
    version,
    rev,
    name: diagram.name,
    nodes: diagram.nodes.map((node) => ({
      id: node.id,
      op: opOf(node),
      ...(opOf(node) === "stock_at_least" ? { minimum: Number(mins[node.id] ?? 1) } : {}),
    })),
    branches: Object.fromEntries(
      Object.entries(branches).filter(([id]) => conditionEdges.some((edge) => edge.id === id)),
    ),
    sample: { sku: "DEMO", quantity: Number(sampleOrder), stock: { DEMO: Number(sampleStock) } },
  };
  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(false);
    try {
      await fn();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const options = operations.map(([value, br, en]) => ({ value, label: say(br, en) }));
  const update = (fn: () => void) => {
    setResult(undefined);
    setError(false);
    fn();
  };
  return (
    <div className="spec-diagram">
      <p className="spec-block__note">
        {say("Simulação com SKU DEMO. Nenhum pedido é enviado.", "Simulation with SKU DEMO. No orders are sent.")}
      </p>
      {saved.isPending && <p role="status">{say("Buscando proposta…", "Checking for a proposal…")}</p>}
      {!proposal && saved.isSuccess && (
        <>
          {diagram.nodes.map((node) => (
            <Field key={node.id} label={node.label}>
              <Select
                value={opOf(node) || undefined}
                options={options}
                placeholder={say("Escolher operação", "Choose operation")}
                disabled={busy}
                onValueChange={(value) => update(() => setOps({ ...ops, [node.id]: value }))}
              />
            </Field>
          ))}
          {diagram.nodes
            .filter((node) => opOf(node) === "stock_at_least")
            .map((node) => (
              <Field key={node.id} label={`${say("Mínimo", "Minimum")} · ${node.label}`}>
                <Input
                  type="number"
                  min="1"
                  max="100000"
                  value={mins[node.id] ?? "1"}
                  disabled={busy}
                  onChange={(e) => update(() => setMins({ ...mins, [node.id]: e.target.value }))}
                />
              </Field>
            ))}
          {conditionEdges.map((edge) => (
            <Field key={edge.id} label={edge.label || `${edge.from} → ${edge.to}`}>
              <Select
                value={edge.id in branches ? String(branches[edge.id]) : undefined}
                disabled={busy}
                placeholder={say("Escolher resultado", "Choose outcome")}
                options={[
                  { value: "true", label: say("Verdadeiro", "True") },
                  { value: "false", label: say("Falso", "False") },
                ]}
                onValueChange={(v) => update(() => setBranches({ ...branches, [edge.id]: v === "true" }))}
              />
            </Field>
          ))}
          <Field label={say("Quantidade pedida", "Quantity ordered")}>
            <Input
              type="number"
              min="1"
              max="100000"
              value={sampleOrder}
              disabled={busy}
              onChange={(e) => update(() => setSampleOrder(e.target.value))}
            />
          </Field>
          <Field label={say("Estoque sintético", "Synthetic stock")}>
            <Input
              type="number"
              min="0"
              max="100000"
              value={sampleStock}
              disabled={busy}
              onChange={(e) => update(() => setSampleStock(e.target.value))}
            />
          </Field>
          <Button
            disabled={busy}
            onClick={() =>
              void work(async () => {
                setResult(undefined);
                setResult(await api.artifacts.simulateDiagram(orgId, artifactId, input));
              })
            }
          >
            {say("Simular", "Simulate")}
          </Button>
        </>
      )}
      {showDrawing && <DiagramDrawing diagram={diagram} simulation={result} branches={input.branches} pt={pt} />}
      {result && (
        <>
          <p role="status">
            {say("Custo da simulação", "Simulation cost")}: {result.cost}
          </p>
          <ol className="spec-block__list">
            {result.steps.map((step) => {
              const label = diagram.nodes.find(({ id }) => id === step.node)?.label;
              const operation = options.find(({ value }) => value === step.operation)?.label;
              return (
                <li key={step.node}>
                  {[label, label === operation ? undefined : operation].filter(Boolean).join(" · ")}
                  {step.branch !== undefined && ` · ${step.branch ? say("Verdadeiro", "True") : say("Falso", "False")}`}
                </li>
              );
            })}
          </ol>
          {result.drafts.map((draft, i) => (
            <p
              key={result.steps.filter((step) => step.operation === "draft_reply")[i]?.node}
              className="spec-block__note"
            >
              {say("Rascunho", "Draft")} · {draft.sku} · {say("Pedido", "Requested")}: {draft.requested} ·{" "}
              {say("Disponível", "Available")}: {draft.available}
            </p>
          ))}
          {!proposal && (
            <>
              <Field label={say("Tabela de estoque no Drive", "Stock table in Drive")}>
                <Select
                  value={stockId}
                  onValueChange={setStockId}
                  disabled={busy}
                  placeholder={say("Escolher tabela", "Choose table")}
                  options={(tables.artifacts ?? [])
                    .filter((file) => file.inDrive)
                    .map(({ id, title }) => ({ value: id, label: title }))}
                />
              </Field>
              {tables.hasNextPage && (
                <Button disabled={tables.isFetchingNextPage} onClick={() => void tables.fetchNextPage()}>
                  {say("Mais tabelas", "More tables")}
                </Button>
              )}
              <Button
                disabled={busy || !stockId}
                onClick={() =>
                  void work(async () => {
                    if (!stockId) return;
                    const proposal = await api.artifacts.proposeDiagram(orgId, artifactId, {
                      ...input,
                      stockArtifactId: stockId,
                    });
                    qc.setQueryData(queryKey, { proposal: { ...proposal, routineId: null } });
                  })
                }
              >
                {say("Propor para aprovação", "Propose for approval")}
              </Button>
            </>
          )}
        </>
      )}
      {proposal && (
        <>
          <p className="spec-block__note">
            {say("Proposta congelada", "Frozen proposal")} · v{version}/r{rev} ·{" "}
            <abbr title={proposal.graphHash} aria-label={proposal.graphHash}>
              {proposal.graphHash.slice(0, 12)}…
            </abbr>
          </p>
          {approval.data && (
            <ApprovalAsk
              approval={approval.data}
              agent={directory.anyAgent(approval.data.agentId)}
              members={directory.memberById}
              peek={false}
            />
          )}
          {approval.isError && <p role="status">{say("Aprovação indisponível", "Approval unavailable")}</p>}
          {approval.data?.status === "approved" && !routineId && (
            <Button
              disabled={busy}
              onClick={() =>
                void work(async () => {
                  const { routineId } = await api.artifacts.activateDiagram(orgId, artifactId, proposal.id);
                  qc.setQueryData(queryKey, { proposal: { ...proposal, routineId } });
                })
              }
            >
              {say("Ativar rotina", "Activate routine")}
            </Button>
          )}
          {routineId && (
            <p role="status">
              {say(
                "Rotina ativada. Configure o webhook em Rotinas.",
                "Routine activated. Set up its webhook in Routines.",
              )}
            </p>
          )}
        </>
      )}
      {(error || saved.isError) && (
        <p role="alert">
          {say(
            "Não foi possível continuar. Confira o fluxo, a revisão e o acesso à tabela.",
            "Could not continue. Check the flow, revision and table access.",
          )}
        </p>
      )}
    </div>
  );
}
