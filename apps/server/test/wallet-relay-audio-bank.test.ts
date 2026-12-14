import { afterEach, describe, expect, test } from "bun:test";
import { WalletRelayError } from "@talos/adapters";
import { schema } from "@talos/db";
import { setWalletRelayBlocked } from "@talos/engine";
import {
  AUDIO_BANK_SIGNED_URL_TTL_SEC,
  WALLET_RELAY_AUDIO_BANK_DAILY,
  WALLET_RELAY_AUDIO_BANK_LIMIT,
} from "../src/routes/wallet-relay/audio-bank";
import { createWalletRelayPair, type WalletRelayPair } from "./wallet-relay-harness";

const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

let pair: WalletRelayPair | null = null;
afterEach(async () => {
  await pair?.close();
  pair = null;
});

describe("POST audio-bank/search", () => {
  test("needs the installation's credentials", async () => {
    pair = await createWalletRelayPair();
    const res = await pair.relay.app.request("/audio-bank/search", { method: "POST" });
    expect(res.status).toBe(401);
  });

  test("a relay without an audio bank answers 404 audio_bank_unavailable", async () => {
    pair = await createWalletRelayPair();
    const res = await pair.installation.client.request("audio-bank/search", {
      method: "POST",
      org: ORG,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "sfx", query: "whoosh" }),
    });
    expect(res.status).toBe(404);
    expect((await WalletRelayError.from(res)).code).toBe("audio_bank_unavailable");
  });

  test("a registered installation searches the audio bank and gets presigned hits", async () => {
    const seen: Record<string, unknown>[] = [];
    pair = await createWalletRelayPair({
      services: {
        audioBank: {
          search: async (q) => {
            seen.push(q as Record<string, unknown>);
            return {
              total: 356,
              hits: [
                {
                  id: "sfx-123",
                  kind: "sfx",
                  title: "Whoosh rapido",
                  category: "whoosh",
                  tags: ["transicao"],
                  durationMs: 380,
                  hitMs: 140,
                  gainDb: -14,
                  format: "wav",
                  license: "private",
                  url: "https://storage.example/doug-audio-bank/sfx/whoosh.wav?X-Amz-Signature=sig",
                },
              ],
            };
          },
        },
      },
    });
    const res = await pair.installation.client.request("audio-bank/search", {
      method: "POST",
      org: ORG,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "sfx", query: "whoosh", limit: 2 }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { total: number; hits: { id: string; url?: string }[] };
    expect(body.total).toBe(356);
    expect(body.hits[0]?.id).toBe("sfx-123");
    expect(body.hits[0]?.url).toContain("X-Amz-Signature=sig");
    expect(seen[0]).toEqual({ kind: "sfx", query: "whoosh", limit: 2 });
  });

  test("a blocked installation is refused", async () => {
    pair = await createWalletRelayPair({
      services: { audioBank: { search: async () => ({ hits: [], total: 0 }) } },
    });
    const [row] = await pair.relay.db.select().from(schema.walletRelayInstallations);
    await setWalletRelayBlocked(pair.relay.db, row?.id ?? "", true);
    const res = await pair.installation.client.request("audio-bank/search", {
      method: "POST",
      org: ORG,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "sfx" }),
    });
    expect(res.status).toBe(403);
    expect((await WalletRelayError.from(res)).code).toBe("blocked");
  });

  test("rate limits excessive audio-bank requests", async () => {
    pair = await createWalletRelayPair({
      services: { audioBank: { search: async () => ({ hits: [], total: 0 }) } },
    });
    let last = 0;
    for (let i = 0; i <= WALLET_RELAY_AUDIO_BANK_LIMIT.limit; i++) {
      last = (
        await pair.installation.client.request("audio-bank/search", {
          method: "POST",
          org: ORG,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "sfx" }),
        })
      ).status;
    }
    expect(last).toBe(429);
  });

  test("R4: an anonymous registration with no workspace can't page through the bank", async () => {
    // Was: a bare `POST instances` paged through the whole bank, with signed URLs, free, in three searches.
    const entries = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, url: `https://bank.example/t${i}.wav` }));
    let asked = 0;
    pair = await createWalletRelayPair({
      services: {
        audioBank: {
          search: async (q) => {
            asked++;
            const ex = new Set(q.excludeIds ?? []);
            return { hits: entries.filter((e) => !ex.has(e.id)).slice(0, q.limit ?? 10) as never, total: 60 };
          },
        },
      },
    });
    const reg = await pair.relay.app.request("/instances", { method: "POST", body: "{}" });
    const { id, secret } = (await reg.json()) as { id: string; secret: string };
    const res = await pair.relay.app.request("/audio-bank/search", {
      method: "POST",
      headers: { authorization: `Bearer ${id}.${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ limit: 25 }),
    });
    expect(res.status).toBe(400);
    expect(asked).toBe(0);
  });

  test("an installation gets at most its day's sounds, and a signed address lasts minutes", async () => {
    expect(AUDIO_BANK_SIGNED_URL_TTL_SEC).toBeLessThanOrEqual(15 * 60);
    const entries = Array.from({ length: 1000 }, (_, i) => ({ id: `t${i}`, url: `https://bank.example/t${i}.wav` }));
    pair = await createWalletRelayPair({
      services: {
        audioBank: {
          search: async (q) => {
            const ex = new Set(q.excludeIds ?? []);
            return { hits: entries.filter((e) => !ex.has(e.id)).slice(0, q.limit ?? 10) as never, total: 1000 };
          },
        },
      },
    });
    const [row] = await pair.relay.db.select().from(schema.walletRelayInstallations);
    // Most of the day already handed out: the next search answers only what is left.
    for (let i = 0; i < WALLET_RELAY_AUDIO_BANK_DAILY.limit - 5; i++)
      await pair.relay.rateLimiter.consume(`wallet-relay:audio-bank:day:${row?.id}`, WALLET_RELAY_AUDIO_BANK_DAILY);
    const search = () =>
      pair?.installation.client.request("audio-bank/search", {
        method: "POST",
        org: ORG,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 25 }),
      }) as Promise<Response>;
    const last = await search();
    expect(last.status).toBe(200);
    expect(((await last.json()) as { hits: unknown[] }).hits).toHaveLength(5);
    expect((await search()).status).toBe(429);
  });
});
