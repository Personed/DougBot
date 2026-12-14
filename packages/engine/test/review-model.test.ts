import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { customModelId, setCustomModels } from "@talos/providers";
import { agentBudgetState, BudgetExceededError, createCredential, resolveReviewModel } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  if (f) {
    setCustomModels(f.org.id, {});
    await f.close();
  }
});

describe("review model selection and gateway.completeForAgent", () => {
  test("picks the provider's cheaper default model when input price is strictly lower", async () => {
    f = await setup();
    const resolved = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      { ...f.agent, model: "claude-sonnet-5-5" },
    );
    expect(resolved?.model).toBe("claude-haiku-5-5");
  });

  test("keeps the agent's own model when already on the cheapest model or on an unpriced custom endpoint", async () => {
    f = await setup();
    const ownCheapest = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      { ...f.agent, model: "claude-haiku-5-5" },
    );
    expect(ownCheapest?.model).toBe("claude-haiku-5-5");

    // Unpriced custom endpoint model: keeps the agent's own model instead of assuming another model is cheaper.
    const [customCred] = await f.db
      .insert(schema.providerCredentials)
      .values({
        orgId: f.org.id,
        provider: "custom",
        label: "Local vLLM",
        secretCiphertext: "v1.iv.ct.tag",
        wrappedDataKey: "wrapped",
        kekId: "local:v1",
        keyHint: "1234",
        options: {
          endpoint: {
            style: "openai",
            baseURL: "https://llm.example.com/v1",
            models: [{ id: "my-local-model", check: "ok" }],
          },
        },
      })
      .returning();
    if (!customCred) throw new Error("custom credential insert failed");
    const customModel = customModelId(customCred.id, "my-local-model");
    setCustomModels(f.org.id, {
      [customModel]: {
        provider: "custom",
        label: "my-local-model",
        prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        serverSideFallback: false,
        unpriced: true,
      },
    });
    const customAgent = { ...f.agent, model: customModel, credentialId: customCred.id };
    const resolvedCustom = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      customAgent,
    );
    expect(resolvedCustom?.model).toBe(customModel);
  });

  test("computer brain without its own provider key falls back to workspace summary model, or null when no keys exist", async () => {
    f = await setup();
    // Revoke the default Anthropic key so no provider key exists.
    await f.db
      .update(schema.providerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.providerCredentials.orgId, f.org.id));

    const claudeCodeAgent = { ...f.agent, brain: "claude_code" as const, brainModel: null, credentialId: null };
    const none = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      claudeCodeAgent,
    );
    expect(none).toBeNull();

    // Add an OpenAI key: computer brain falls back to workspace summary model through the Gateway.
    await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "OpenAI",
      apiKey: "sk-openai-test-key-1234",
    });
    const fallback = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      claudeCodeAgent,
    );
    expect(fallback?.model).toBe("gpt-6-luna");
  });

  test("completeForAgent checks agent budget, runs without tools, records usage_records and updates agent spend", async () => {
    f = await setup({
      reply: () => ({
        chunks: ['{"operations":[]}'],
        usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    });

    const result = await f.gateway.completeForAgent({
      orgId: f.org.id,
      agentId: f.agent.id,
      model: "claude-haiku-5-5",
      system: "Review memories.",
      messages: [{ role: "user", content: "Chat transcript" }],
      maxTokens: 1024,
    });

    expect(result.text).toBe('{"operations":[]}');
    expect(result.costNanoUsd).toBeGreaterThan(0);
    // Tool-less call: no tools sent to the provider.
    expect(f.provider.calls[0]?.request.tools).toBeUndefined();

    const [usageRow] = await f.db
      .select()
      .from(schema.usageRecords)
      .where(and(eq(schema.usageRecords.orgId, f.org.id), eq(schema.usageRecords.id, result.usageRecordId)));
    expect(usageRow?.agentId).toBe(f.agent.id);
    expect(usageRow?.kind).toBe("summary");
    expect(usageRow?.costNanoUsd).toBe(result.costNanoUsd);

    const budget = await agentBudgetState(f.db, f.org.id, f.agent.id);
    expect(budget.spentNanoUsd).toBe(result.costNanoUsd);

    // Exhaust the agent's budget and verify BudgetExceededError blocks the next call.
    await f.db
      .update(schema.agents)
      .set({ monthlyBudgetNanoUsd: result.costNanoUsd })
      .where(eq(schema.agents.id, f.agent.id));

    await expect(
      f.gateway.completeForAgent({
        orgId: f.org.id,
        agentId: f.agent.id,
        model: "claude-haiku-5-5",
        system: "Review memories.",
        messages: [{ role: "user", content: "Chat transcript" }],
        maxTokens: 1024,
      }),
    ).rejects.toThrow(BudgetExceededError);
  });
});
