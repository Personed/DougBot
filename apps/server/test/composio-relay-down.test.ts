/** A self-hosted server reaches some apps only through TALOS's relay: when it gives no answer, the person reads why. */
import { expect, test } from "bun:test";
import { ComposioRelayUnreachableError, createComposioRelayClient } from "@talos/adapters";
import { Hono } from "hono";
import { domainErrorResponse } from "../src/http/errors";

test("a relay that gives no answer is said as such, never a 500", async () => {
  const client = createComposioRelayClient({
    url: "https://relay.example",
    publicUrl: "https://self.example",
    fetch: (async () => {
      throw new TypeError("ECONNREFUSED");
    }) as unknown as typeof fetch,
    credentials: { get: async () => null, save: async () => {}, clear: async () => {} },
  });
  const error = await client.listTools("gmail", "latest").catch((e) => e);
  expect(error).toBeInstanceOf(ComposioRelayUnreachableError);
  const app = new Hono();
  app.onError((e, c) => domainErrorResponse(e, c) ?? c.text("unknown", 500));
  app.get("/", () => {
    throw error;
  });
  const res = await app.request("/");
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ error: { code: "composio.relay_unreachable" } });
});
