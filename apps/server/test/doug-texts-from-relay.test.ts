import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WalletRelayError } from "@talos/adapters";
import {
  type DougTeamTexts,
  dougTeamTexts,
  dougTextsState,
  isSealedBundle,
  sealHouseBundle,
  setDougTeamTexts,
  setDougTeamTrouble,
} from "@talos/engine";
import { dougTextsWithoutSource, RELAY_BUNDLE_FILE, unlockDougTextsThroughRelay } from "../src/doug-texts-unlock";
import { createLogger } from "../src/logger";
import { WALLET_RELAY_CRAFT_BUNDLE_LIMIT } from "../src/routes/wallet-relay/craft";
import { createWalletRelayPair, type WalletRelayPair } from "./wallet-relay-harness";

// A server built from the repository carries no Doug team texts (docs/adr/doug-0063-protected-house-material.md): it
// fetches the sealed bundle from TALOS's wallet relay and opens it with the relay's key, like the published image
// (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md, addendum 2026-12-06).

const KEY = "c".repeat(64);
const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

let pair: WalletRelayPair | null = null;
let dir: string;
let texts: DougTeamTexts;
let unlock: ReturnType<typeof unlockDougTextsThroughRelay> | null = null;

beforeEach(async () => {
  texts = dougTeamTexts() as DougTeamTexts;
  dir = await mkdtemp(join(tmpdir(), "doug-from-relay-"));
});
afterEach(async () => {
  unlock?.stop();
  unlock = null;
  setDougTeamTrouble(null);
  setDougTeamTexts(texts);
  await pair?.close();
  pair = null;
  await rm(dir, { recursive: true, force: true });
});

/** A relay whose image carries the sealed bundle (and hands out its key, unless `key` is false). */
async function relayWithBundle(o: { key?: boolean; file?: Uint8Array | string } = {}) {
  const file = join(dir, "relay-texts.enc");
  await writeFile(file, o.file ?? sealHouseBundle(texts, KEY));
  return createWalletRelayPair({
    env: { DOUG_TEAM_TEXTS: file, ...(o.key === false ? {} : { DOUG_CRAFT_RELAY_KEY: KEY }) },
  });
}

describe("GET craft/bundle", () => {
  test("serves the sealed bundle the relay's image carries, and nothing else", async () => {
    pair = await relayWithBundle();
    const res = await pair.installation.client.request("craft/bundle", { org: ORG });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(isSealedBundle(bytes)).toBe(true);
    expect(Buffer.from(bytes).equals(await readFile(join(dir, "relay-texts.enc")))).toBe(true);
  });

  test("needs the installation's credentials and a workspace", async () => {
    pair = await relayWithBundle();
    expect((await pair.relay.app.request("/craft/bundle")).status).toBe(401);
    expect((await pair.installation.client.request("craft/bundle")).status).toBe(400);
  });

  for (const [name, setup] of [
    ["no key to hand out", () => relayWithBundle({ key: false })],
    ["texts that aren't sealed", () => relayWithBundle({ file: JSON.stringify({ agents: {}, skills: {} }) })],
    [
      "no texts at all",
      () => createWalletRelayPair({ env: { DOUG_TEAM_TEXTS: "/nowhere/texts.enc", DOUG_CRAFT_RELAY_KEY: KEY } }),
    ],
  ] as const)
    test(`a relay with ${name} answers craft_unavailable`, async () => {
      pair = await setup();
      const res = await pair.installation.client.request("craft/bundle", { org: ORG });
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).not.toContain("DOUGCRAFT1");
      expect((await WalletRelayError.from(new Response(body, { status: 404 }))).code).toBe("craft_unavailable");
    });

  test("an installation asking in a loop is held", async () => {
    pair = await relayWithBundle();
    let last = 0;
    for (let i = 0; i <= WALLET_RELAY_CRAFT_BUNDLE_LIMIT.limit; i++) {
      const res = await pair.installation.client.request("craft/bundle", { org: ORG });
      await res.body?.cancel();
      last = res.status;
    }
    expect(last).toBe(429);
  });
});

describe("a server with no texts of its own", () => {
  test("fetches the bundle, unlocks it and keeps it sealed for the next boot", async () => {
    pair = await relayWithBundle();
    setDougTeamTexts(null);
    const keepIn = join(dir, "files", ".house");
    unlock = unlockDougTextsThroughRelay({
      source: { fromRelay: true, keepIn },
      relay: pair.installation.client,
      org: async () => ORG,
      db: pair.installation.db,
      log: createLogger("error"),
    });
    await unlock.first;
    expect(dougTeamTexts()).toEqual(texts);
    expect(dougTextsState()).toEqual({ state: "ready" });
    const kept = await readFile(join(keepIn, RELAY_BUNDLE_FILE));
    expect(isSealedBundle(kept)).toBe(true);
    expect(kept.toString("utf8")).not.toContain(Object.values(texts.agents)[0]?.slice(0, 40) ?? "-");
  });

  test("with the relay away, the team waits and says so, then opens once it answers", async () => {
    pair = await relayWithBundle();
    setDougTeamTexts(null);
    let up = false;
    const client = pair.installation.client;
    unlock = unlockDougTextsThroughRelay({
      source: { fromRelay: true, keepIn: null },
      relay: {
        request: async (path, init) => {
          if (!up) return new Response("<html>down</html>", { status: 502 });
          return client.request(path, init);
        },
      },
      org: async () => ORG,
      db: pair.installation.db,
      log: createLogger("error"),
      retryMs: 1,
      maxRetryMs: 4,
    });
    await unlock.first;
    expect(dougTextsState()).toMatchObject({ state: "waiting", cause: "relay_unreachable" });
    up = true;
    for (let i = 0; i < 400 && !dougTeamTexts(); i++) await Bun.sleep(5);
    expect(dougTeamTexts()).toEqual(texts);
  });

  test("a relay that serves no bundle is said as refusing, and asked again", async () => {
    pair = await relayWithBundle({ key: false });
    setDougTeamTexts(null);
    unlock = unlockDougTextsThroughRelay({
      source: { fromRelay: true, keepIn: null },
      relay: pair.installation.client,
      org: async () => ORG,
      db: pair.installation.db,
      log: createLogger("error"),
      retryMs: 60_000,
    });
    await unlock.first;
    expect(dougTextsState()).toMatchObject({ state: "waiting", cause: "relay_refused" });
  });
});

describe("what a server with no texts source does", () => {
  test("fetches from the relay when it is on, kept under FILES_DIR", () => {
    expect(dougTextsWithoutSource({ FILES_DIR: "/data/files" }, "relay")).toEqual({
      fromRelay: true,
      keepIn: join("/data/files", ".house"),
    });
    expect(dougTextsWithoutSource({}, "relay")).toEqual({ fromRelay: true, keepIn: null });
  });

  test("says relay_off without the relay", () => {
    expect(dougTextsWithoutSource({}, "off")).toBe("relay_off");
    expect(dougTextsWithoutSource({}, "direct")).toBe("relay_off");
  });

  test("DOUG_TEAM_TEXTS=off wants no team and hears nothing of it", () => {
    expect(dougTextsWithoutSource({ DOUG_TEAM_TEXTS: "off" }, "relay")).toBeNull();
    expect(dougTextsWithoutSource({ DOUG_TEAM_TEXTS: " OFF " }, "off")).toBeNull();
  });
});
