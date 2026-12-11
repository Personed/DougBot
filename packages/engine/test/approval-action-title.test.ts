import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  approvalActionTitle,
  createSetupToolSource,
  createToolGateway,
  extractActionFromWhy,
  grantScopes,
  heldCommandKind,
  isCodeApprovalTitle,
  listApprovals,
  OFFER_APPROVALS_TOOL,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  SANDBOX_SCOPE,
  spokenDelegationReply,
  stripCodeRunnerPrefix,
  type ToolContext,
  updateSandboxSettings,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

describe("approval action titles in plain words", () => {
  test("recognizes and strips bare code-runner labels without altering concrete titles", () => {
    expect(isCodeApprovalTitle("Run bash code")).toBe(true);
    expect(isCodeApprovalTitle("Run python code with PAY_TOKEN")).toBe(true);
    expect(isCodeApprovalTitle("Run script sync.py of the skill sales")).toBe(true);
    expect(isCodeApprovalTitle("Run as administrator")).toBe(true);
    expect(isCodeApprovalTitle("Rodar código bash")).toBe(true);
    expect(isCodeApprovalTitle("Rodar código python com ACME_KEY")).toBe(true);
    expect(isCodeApprovalTitle("Rodar o script relatorio.py da habilidade vendas")).toBe(true);
    expect(isCodeApprovalTitle("Executar como administrador")).toBe(true);
    expect(isCodeApprovalTitle("")).toBe(true);

    expect(isCodeApprovalTitle("Somar os pagamentos de ontem no Mercado Pago")).toBe(false);
    expect(isCodeApprovalTitle("Executar o backup do banco de dados")).toBe(false);
    expect(isCodeApprovalTitle("Rodar a rotina de cobrança")).toBe(false);

    expect(stripCodeRunnerPrefix("Rodar código bash para baixar as vendas de ontem.")).toBe(
      "Baixar as vendas de ontem",
    );
    expect(stripCodeRunnerPrefix("Executar um script python para sincronizar estoque no ERP")).toBe(
      "Sincronizar estoque no ERP",
    );
    expect(stripCodeRunnerPrefix("Run python code to export the monthly invoice list.")).toBe(
      "Export the monthly invoice list",
    );
    expect(stripCodeRunnerPrefix("Rodar código bash")).toBe("");
  });

  test("resolves priority: explicit action > why opening sentence > non-code title > held kind > Vault keys > skill > non-code fallback", () => {
    expect(
      approvalActionTitle({
        tool: "run_code",
        title: "Run python code",
        why: "Somar os pagamentos de ontem. Preciso fechar o caixa.",
        params: { language: "python", action: "Fechar os pagamentos do Mercado Pago" },
      }),
    ).toBe("Fechar os pagamentos do Mercado Pago");

    expect(
      approvalActionTitle({
        tool: "run_code",
        title: "Run bash code",
        why: "Rodar código bash para atualizar o catálogo da loja. O cliente pediu.",
        params: { language: "bash" },
      }),
    ).toBe("Atualizar o catálogo da loja");

    // Rejects bare code-runner `action` and extracts from `why`.
    expect(
      approvalActionTitle({
        tool: "run_code",
        title: "Run bash code",
        why: "Sincronizar pedidos pagos no ERP. Sem isso o envio atrasa.",
        params: { language: "bash", action: "Rodar código bash" },
      }),
    ).toBe("Sincronizar pedidos pagos no ERP");

    // Held command kinds map cleanly in EN and PT.
    const mergeWhy = "This is a merge, so the computer waits for a person's approval before running it.";
    expect(heldCommandKind(mergeWhy)).toBe("merge");
    expect(approvalActionTitle({ tool: "run_code", title: "Run bash code", why: mergeWhy }, "en")).toBe("Make a merge");
    expect(approvalActionTitle({ tool: "run_code", title: "Run bash code", why: mergeWhy }, "pt")).toBe(
      "Fazer um merge",
    );

    const pushWhy =
      "This push goes to the default branch main, so the computer waits for a person's approval before running it.";
    expect(heldCommandKind(pushWhy)).toBe("push");
    expect(approvalActionTitle({ tool: "run_code", title: "Run bash code", why: pushWhy }, "pt")).toBe(
      "Enviar alterações ao repositório",
    );

    // Server fallbacks re-localize cleanly when a card asks for Portuguese.
    expect(
      approvalActionTitle(
        {
          tool: "run_code",
          title: "Use saved key PAY_TOKEN",
          why: "",
          params: { language: "python", keys: ["PAY_TOKEN"] },
        },
        "pt",
      ),
    ).toBe("Usar a chave PAY_TOKEN");

    expect(
      approvalActionTitle(
        {
          tool: "run_skill_script",
          title: "Run script sync.py of the skill faturamento",
          why: "",
          params: { skill: "faturamento", path: "sync.py" },
        },
        "pt",
      ),
    ).toBe("Usar a habilidade faturamento");

    expect(
      approvalActionTitle({ tool: "run_as_admin", title: "Run as administrator", why: "", params: {} }, "pt"),
    ).toBe("Executar uma ação de administrador no computador");

    expect(extractActionFromWhy("The workspace requires a person's approval for this call.")).toBeNull();
    expect(
      approvalActionTitle({ tool: "github_merge_pull_request", title: "Make a merge", why: "", params: {} }, "pt"),
    ).toBe("Make a merge");
  });

  test("gateway persists concrete action title on run_code, legacy rows normalize via listApprovals, and offer_approvals + voice use concrete actions", async () => {
    f = await setup({ rightHand: true, machines: true });
    const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Box" });
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: true });
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: SANDBOX_SCOPE }]);
    await f.db
      .update(schema.agents)
      .set({ machineId: paired.machineId, approvalsLevel: "always" })
      .where(eq(schema.agents.id, f.agent.id));

    const [lodi] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!lodi) throw new Error("no right hand");

    const trigger = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev atualiza as vendas",
    });
    const [agentRun] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, trigger.id));
    if (!agentRun) throw new Error("no run");

    const gateway = f.tools;
    if (!gateway) throw new Error("no tools");
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: agentRun.id,
      channelId: f.general.id,
      threadRootId: agentRun.threadRootId,
      triggerMessageId: trigger.id,
    };

    const res = await gateway.invoke(ctx, {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "run_code",
      input: {
        language: "python",
        code: "print(123)",
        why: "Somar os pagamentos de ontem no Mercado Pago. O relatório da manhã precisa do total.",
      },
    });
    if (res.type !== "approval") throw new Error(`expected approval, got ${res.type}`);
    expect(res.approval.title).toBe("Somar os pagamentos de ontem no Mercado Pago");
    expect(res.approval.title.toLowerCase()).not.toContain("python");
    expect(res.approval.title.toLowerCase()).not.toContain("code");

    // Legacy row with technical title already in DB normalizes when read back via listApprovals.
    const [legacy] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        toolUseId: `tu_${crypto.randomUUID()}`,
        tool: "run_code",
        scope: SANDBOX_SCOPE,
        params: { language: "bash", code: "curl https://api.example.com" },
        actionHash: `hash_${crypto.randomUUID()}`,
        title: "Run bash code",
        why: "Rodar código bash para conferir o estoque no depósito. Falta fechar a reposição.",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    if (!legacy) throw new Error("no legacy row");

    const listed = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
    expect(listed.find((a) => a.id === legacy.id)?.title).toBe("Conferir o estoque no depósito");

    // Right hand offer_approvals names each agent + concrete action, never "Run bash code" / "Run python code".
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const lodiTrigger = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "o que tá pendente?",
    });
    const [lodiRun] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, lodiTrigger.id));
    if (!lodiRun) throw new Error("no lodi run");

    const setupGateway = createToolGateway({ sources: [createSetupToolSource({ pubsub: f.pubsub })] });
    const offered = await setupGateway.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: lodi.id,
        runId: lodiRun.id,
        channelId: dm.id,
        threadRootId: lodiRun.threadRootId,
        triggerMessageId: lodiTrigger.id,
      },
      {
        toolUseId: `tu_${crypto.randomUUID()}`,
        name: OFFER_APPROVALS_TOOL,
        input: { why: "Aprovações esperando você." },
      },
    );
    if (offered.type !== "result") throw new Error(`expected result, got ${offered.type}`);
    expect(offered.output.content).toContain("nothing is decided yet");
    expect(offered.output.content).toContain("Dev: Somar os pagamentos de ontem no Mercado Pago");
    expect(offered.output.content).toContain("Dev: Conferir o estoque no depósito");
    expect(offered.output.content).not.toContain("Run bash code");
    expect(offered.output.content).not.toContain("Run python code");

    // Voice delegation cue also normalizes legacy bodyParams.title with meta.why.
    const voiceCue = spokenDelegationReply([
      {
        body: "",
        meta: {
          bodyCode: "approval_request",
          bodyParams: { title: "Run python code" },
          approvalId: legacy.id,
          why: "Atualizar a planilha de clientes. O time comercial pediu hoje.",
        },
      },
    ]);
    expect(voiceCue).toContain("Atualizar a planilha de clientes");
    expect(voiceCue).not.toContain("Run python code");
  });
});
