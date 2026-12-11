import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WalletRelayUnreachableError } from "@talos/adapters";
import { type Database, schema } from "@talos/db";
import { createTestDatabase } from "@talos/db/testing";
import {
  createLocalKeyWrapper,
  type DougTeamTexts,
  dougTeamTexts,
  dougTextsState,
  houseKeyStore,
  sealHouseBundle,
  setDougTeamTexts,
  setDougTeamTrouble,
} from "@talos/engine";
import { unlockDougTextsThroughRelay } from "../src/doug-texts-unlock";
import { createLogger } from "../src/logger";

// The key TALOS's wallet relay hands is kept sealed, so a restart with the relay out of reach keeps the Doug team
// (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md, addendum 2026-12-05). The relay turning the
// installation away drops it.

const KEY = "k".repeat(64);
const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const quiet = createLogger("error");
const wrapper = createLocalKeyWrapper("a-secret-of-this-installation-and-no-other");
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
  dir = await mkdtemp(join(tmpdir(), "doug-kept-"));
  source = join(dir, "doug-team-texts.enc");
  await writeFile(source, sealHouseBundle(texts, KEY));
  setDougTeamTexts(null);
  await store().forget();
});
afterEach(async () => {
  unlock?.stop();
  setDougTeamTrouble(null);
  setDougTeamTexts(texts);
  await rm(dir, { recursive: true, force: true });
});

const store = (wrappers = [wrapper]) => houseKeyStore(database.db, () => wrappers);

type Relay = "up" | "down" | "turned away" | "rotated" | 503;
/** TALOS's wallet relay in the state `at.now` says. */
function relay(start: Relay) {
  const at = { now: start, calls: 0 };
  return {
    at,
    request: async () => {
      at.calls++;
      if (at.now === "down") throw new WalletRelayUnreachableError("ECONNREFUSED");
      if (at.now === "up") return new Response(JSON.stringify({ key: KEY }), { status: 200 });
      if (at.now === "rotated") return new Response(JSON.stringify({ key: "9".repeat(64) }), { status: 200 });
      if (at.now === "turned away")
        return new Response(JSON.stringify({ error: { code: "blocked" } }), { status: 403 });
      return new Response("<html>away</html>", { status: at.now });
    },
  };
}

/** A server booting: nothing in memory, the relay as `r` says. */
async function boot(r: ReturnType<typeof relay>, o: { retryMs?: number; wrappers?: (typeof wrapper)[] } = {}) {
  unlock?.stop();
  setDougTeamTexts(null);
  setDougTeamTrouble(null);
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: r,
    org: async () => ORG,
    db: database.db,
    kept: store(o.wrappers),
    log: quiet,
    retryMs: o.retryMs ?? 60_000,
    askNowMs: 60_000,
  });
  await unlock.first;
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

test("the key the relay hands is kept sealed, never readable", async () => {
  await boot(relay("up"));
  expect(dougTextsState()).toEqual({ state: "ready" });
  const [row] = await database.db.select().from(schema.instanceHouseKey);
  expect(row?.secret).toBeDefined();
  expect(row?.secret).not.toContain(KEY);
  expect(await store().get()).toBe(KEY);
});

for (const away of ["down", 503] as const)
  test(`a boot with the relay out of reach (${away}) has the team, from the kept key`, async () => {
    await boot(relay("up"));
    const r = relay(away);
    await boot(r);
    expect(dougTextsState()).toEqual({ state: "ready" });
    expect(dougTeamTexts()?.agents.doug).toBe(texts.agents.doug as string);
    expect(await store().get()).toBe(KEY);
  });

test("the relay turning the installation away drops the kept key and says the team is not coming", async () => {
  await boot(relay("up"));
  await boot(relay("turned away"));
  expect(dougTextsState()).toEqual({ state: "refused", cause: "relay_refused" });
  expect(dougTeamTexts()).toBeNull();
  expect(await store().get()).toBeNull();
  // Gone for good: a later boot with the relay away has nothing to open with.
  await boot(relay("down"));
  expect(dougTextsState()).toMatchObject({ state: "waiting", cause: "relay_unreachable" });
});

test("a team open on the kept key goes on asking, and leaves when the relay turns the installation away", async () => {
  await boot(relay("up"));
  const r = relay("down");
  await boot(r, { retryMs: 1 });
  expect(dougTextsState()).toEqual({ state: "ready" });
  r.at.now = "turned away";
  await until(() => dougTextsState()?.state === "refused");
  expect(dougTeamTexts()).toBeNull();
  expect(await store().get()).toBeNull();
});

test("once the relay answers again the asking ends", async () => {
  await boot(relay("up"));
  const r = relay("down");
  await boot(r, { retryMs: 1 });
  r.at.now = "up";
  await until(() => r.at.calls > 1);
  await Bun.sleep(40);
  const asked = r.at.calls;
  await Bun.sleep(40);
  expect(r.at.calls).toBe(asked);
  expect(dougTextsState()).toEqual({ state: "ready" });
});

test("a boot has the team from the kept key before the relay answers, and a refusal then takes it away", async () => {
  await boot(relay("up"));
  unlock?.stop();
  setDougTeamTexts(null);
  const answer = Promise.withResolvers<Response>();
  unlock = unlockDougTextsThroughRelay({
    source,
    // A relay out of reach: nothing comes back until its time limit.
    relay: { request: () => answer.promise },
    org: async () => ORG,
    db: database.db,
    kept: store(),
    log: quiet,
    retryMs: 60_000,
    askNowMs: 60_000,
  });
  await until(() => dougTextsState()?.state === "ready");
  expect(dougTeamTexts()?.agents.doug).toBe(texts.agents.doug as string);
  answer.resolve(new Response(JSON.stringify({ error: { code: "blocked" } }), { status: 403 }));
  await unlock.first;
  expect(dougTextsState()).toEqual({ state: "refused", cause: "relay_refused" });
  expect(dougTeamTexts()).toBeNull();
  expect(await store().get()).toBeNull();
});

test("a relay key that doesn't open this image leaves the team on the kept one", async () => {
  await boot(relay("up"));
  await boot(relay("rotated"));
  expect(dougTextsState()).toEqual({ state: "ready" });
  expect(await store().get()).toBe(KEY);
});

test("a key kept under another installation secret is as none", async () => {
  await boot(relay("up"));
  await boot(relay("down"), { wrappers: [createLocalKeyWrapper("another-secret-altogether-0123456789")] });
  expect(dougTextsState()).toMatchObject({ state: "waiting" });
});
