import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { ProviderError } from "@talos/providers";
import { agentAiState, checkCredential, rotateCredential } from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * ADR 0007, addendum 2026-11-23: a key its provider says it doesn't know (a 401) is marked refused, so its agents read
 * as having no AI and the "Conectar uma IA" card keeps its button; an answer, a passing check or a new key forgets it.
 */

let f: Fixture;
afterEach(() => f?.close());

let refuse = true;
const reply = () =>
  refuse
    ? new ProviderError("provider rejected the request (401): invalid x-api-key", false, 401)
    : { chunks: ["ok"], usage: { inputTokens: 10, outputTokens: 2 } };

const call = (fx: Fixture) =>
  fx.gateway.stream({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    system: "sys",
    messages: [{ role: "user", content: "hello" }],
    maxTokens: 100,
    onDelta: () => {},
  });

const refusedAt = async (fx: Fixture) =>
  (
    await fx.db
      .select({ at: schema.providerCredentials.refusedAt })
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.id, fx.credential.id))
  )[0]?.at ?? null;

test("a 401 marks the key refused and its agent has no AI; an answer forgets it", async () => {
  refuse = true;
  f = await setup({ reply });
  const deps = { db: f.db, gateway: f.gateway };
  expect(await agentAiState(deps, f.agent)).toEqual({ state: "ready" });
  await expect(call(f)).rejects.toBeInstanceOf(ProviderError);
  expect(await refusedAt(f)).not.toBeNull();
  expect(await f.gateway.hasModelCredential(f.agent)).toBe(false);
  expect(await agentAiState(deps, f.agent)).toEqual({ state: "no_ai", reason: "no_key" });
  refuse = false;
  await call(f);
  expect(await refusedAt(f)).toBeNull();
  expect(await agentAiState(deps, f.agent)).toEqual({ state: "ready" });
});

test("no credit or no access leaves the key as it is: they are fixed at the provider with the same key", async () => {
  f = await setup({ reply: () => new ProviderError("no prepaid credit left at the provider", false, 402) });
  await expect(call(f)).rejects.toBeInstanceOf(ProviderError);
  expect(await refusedAt(f)).toBeNull();
  expect(await f.gateway.hasModelCredential(f.agent)).toBe(true);
});

test("a new key or a passing check forgets the refusal; a refused check marks it", async () => {
  refuse = true;
  f = await setup({ reply });
  await expect(checkCredential(f.db, f.gateway, f.owner.id, f.org.id, f.credential.id)).rejects.toMatchObject({
    code: "provider_key_invalid",
  });
  expect(await refusedAt(f)).not.toBeNull();
  refuse = false;
  expect(await checkCredential(f.db, f.gateway, f.owner.id, f.org.id, f.credential.id)).toBe("ok");
  expect(await refusedAt(f)).toBeNull();
  refuse = true;
  await expect(call(f)).rejects.toBeInstanceOf(ProviderError);
  expect(await refusedAt(f)).not.toBeNull();
  await rotateCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, f.credential.id, { apiKey: "sk-ant-new-key-5678" });
  expect(await refusedAt(f)).toBeNull();
  expect(await f.gateway.hasModelCredential(f.agent)).toBe(true);
});
