import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWalletRelayClient, WalletRelayUnreachableError } from "@talos/adapters";
import type { Database } from "@talos/db";
import { createTestDatabase } from "@talos/db/testing";
import {
  type DougTeamTexts,
  dougTeamTexts,
  dougTeamTrouble,
  dougTextsState,
  sealHouseBundle,
  setDougTeamTexts,
  setDougTeamTrouble,
} from "@talos/engine";
import { dougTextsRetryDelay, unlockDougTextsThroughRelay } from "../src/doug-texts-unlock";
import type { Logger } from "../src/logger";

// What a server that boots without the key goes on doing (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md,
// addendum 2026-12-05): it asks for as long as it runs, and only two answers end that.

const KEY = "k".repeat(64);
/** The workspace the relay is asked for (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-05). */
const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
let database: { db: Database; close: () => Promise<void> };
let texts: DougTeamTexts;
let dir: string;
let source: string;
let unlock: ReturnType<typeof unlockDougTextsThroughRelay> | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  texts = dougTeamTexts() as DougTeamTexts;
  dir = await mkdtemp(join(tmpdir(), "doug-retry-"));
  source = join(dir, "doug-team-texts.enc");
  await writeFile(source, sealHouseBundle(texts, KEY));
  setDougTeamTexts(null);
});
afterEach(async () => {
  unlock?.stop();
  setDougTeamTrouble(null);
  setDougTeamTexts(texts);
  await rm(dir, { recursive: true, force: true });
});

const keyAnswer = () => new Response(JSON.stringify({ key: KEY }), { status: 200 });
const relaySays = (status: number, code: string) =>
  new Response(JSON.stringify({ error: { code, message: "no" } }), { status });
const page = (status: number) => new Response("<html>blocked</html>", { status });

/** A relay that answers each unlock with the next of `answers`, then with the key; `null` is no answer at all. */
function relay(...answers: (Response | null)[]) {
  const at = { calls: 0 };
  return {
    at,
    request: async () => {
      const next = answers[at.calls++];
      if (next === null) throw new WalletRelayUnreachableError("ECONNREFUSED");
      return next ?? keyAnswer();
    },
  };
}

function logged() {
  const lines: { level: string; msg: string; fields?: Record<string, unknown> }[] = [];
  const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => {
    lines.push({ level, msg, ...(fields ? { fields } : {}) });
  };
  const log = { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") } as unknown as Logger;
  return { lines, log };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

const ask = (r: Pick<Parameters<typeof unlockDougTextsThroughRelay>[0], "relay">["relay"], log = logged().log) =>
  unlockDougTextsThroughRelay({
    source,
    relay: r,
    org: async () => ORG,
    db: database.db,
    log,
    retryMs: 1,
    maxRetryMs: 4,
    askNowMs: 60_000,
  });

test("the wait doubles up to five minutes and stays there", () => {
  expect([1, 2, 3, 4, 5, 6, 7, 400].map((n) => dougTextsRetryDelay(n) / 1000)).toEqual([
    15, 30, 60, 120, 240, 300, 300, 300,
  ]);
});

test("every answer that isn't the relay turning the installation away is asked again until the team opens", async () => {
  const r = relay(
    null,
    page(502),
    page(503),
    relaySays(429, "rate_limited"),
    // Something in front of the relay: a firewall's page, a portal's 200 with no key in it.
    page(403),
    page(401),
    page(200),
    // The relay itself, releasing no key today.
    relaySays(404, "craft_unavailable"),
    relaySays(500, "internal_error"),
  );
  unlock = ask(r);
  await until(() => dougTeamTexts() !== null);
  expect(r.at.calls).toBe(10);
  expect(dougTeamTrouble()).toBeNull();
});

for (const [status, code] of [
  [401, "unauthorized"],
  [403, "blocked"],
] as const)
  test(`the relay's own ${status} ${code} ends the asking`, async () => {
    const r = relay(relaySays(status, code));
    unlock = ask(r);
    await unlock.first;
    await Bun.sleep(30);
    await unlock.retryNow();
    expect(r.at.calls).toBe(1);
    expect(dougTextsState()).toEqual({ state: "refused", cause: "relay_refused" });
  });

test("a key that doesn't open the bundle ends the asking", async () => {
  const r = relay(new Response(JSON.stringify({ key: "0".repeat(64) }), { status: 200 }));
  unlock = ask(r);
  await unlock.first;
  await Bun.sleep(30);
  expect(r.at.calls).toBe(1);
  expect(dougTeamTrouble()).toBe("unreadable");
});

test("the log says it from the first try, and again with each wait", async () => {
  const { lines, log } = logged();
  unlock = ask(relay(null, null, null), log);
  await unlock.first;
  expect(lines[0]).toMatchObject({ level: "warn", fields: { cause: "relay_unreachable", tries: 1, nextTryInMs: 1 } });
  await until(() => dougTeamTexts() !== null);
  expect(lines.filter((l) => l.level === "warn").map((l) => l.fields?.nextTryInMs)).toEqual([1, 2, 4]);
});

test("trying again dials the relay even while its client still remembers it as away", async () => {
  let up = false;
  let unlocks = 0;
  const client = createWalletRelayClient({
    url: "https://relay.example/api/wallet-relay/v1",
    publicUrl: "http://localhost:3000",
    version: "test",
    credentials: { get: async () => ({ instanceId: "i", secret: "s" }), save: async (c) => c },
    fetch: (async () => {
      unlocks++;
      if (!up) throw new Error("ECONNREFUSED");
      return keyAnswer();
    }) as unknown as typeof fetch,
  });
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: client,
    org: async () => ORG,
    db: database.db,
    log: logged().log,
    askNowMs: 0,
  });
  await unlock.first;
  expect(unlocks).toBe(1);
  up = true;
  // Well inside the minute the client remembers an absence.
  await unlock.retryNow();
  expect(unlocks).toBe(2);
  expect(dougTeamTrouble()).toBeNull();
});

test("a server with no workspace yet still says when the relay is out of reach", async () => {
  const { lines, log } = logged();
  let reach = false;
  const r = relay();
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: { ...r, services: async () => (reach ? { pricing: null, services: [] } : null) },
    org: async () => null,
    db: database.db,
    log,
    retryMs: 1,
    maxRetryMs: 4,
    askNowMs: 60_000,
  });
  await unlock.first;
  expect(dougTeamTrouble()).toBe("relay_unreachable");
  reach = true;
  // Reached: now it is only the workspace it waits for, which the installer says as good news.
  await until(() => dougTeamTrouble() === "no_workspace");
  // Waiting for the first workspace is nobody's failure: said once, looked at again at the first pace.
  await Bun.sleep(30);
  expect(lines.filter((l) => l.level === "info")).toHaveLength(1);
  expect(r.at.calls).toBe(0);
});
