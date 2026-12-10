import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WalletRelayUnreachableError } from "@dougbot/adapters";
import {
  type DougTeamTexts,
  dougTeamTexts,
  dougTeamTrouble,
  sealHouseBundle,
  setDougTeamTexts,
  setDougTeamTrouble,
} from "@dougbot/engine";
import { unlockDougTextsThroughRelay } from "../src/doug-texts-unlock";
import { createLogger } from "../src/logger";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

// A server whose image carries the Doug team sealed, with DougBot's wallet relay away: the team used to be left out of
// every screen with no word (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md, addendum 2026-12-05).

const KEY = "k".repeat(64);
let t: TestServer | undefined;
let texts: DougTeamTexts;
let dir: string;
let source: string;
let unlock: ReturnType<typeof unlockDougTextsThroughRelay> | undefined;

beforeEach(async () => {
  // The preload's stand-ins, sealed as an image carries them, then taken from memory as on a server that just booted.
  texts = dougTeamTexts() as DougTeamTexts;
  dir = await mkdtemp(join(tmpdir(), "doug-away-"));
  source = join(dir, "doug-team-texts.enc");
  await writeFile(source, sealHouseBundle(texts, KEY));
  setDougTeamTexts(null);
});
afterEach(async () => {
  unlock?.stop();
  setDougTeamTrouble(null);
  setDougTeamTexts(texts);
  await t?.close();
  t = undefined;
  await rm(dir, { recursive: true, force: true });
});

type Relay = "down" | "up" | number;

/** DougBot's wallet relay as the unlock meets it, in the state `now` says; every call counted. */
function relay(start: Relay) {
  const at = { now: start, calls: 0 };
  return {
    at,
    request: async () => {
      at.calls++;
      if (at.now === "down") throw new WalletRelayUnreachableError("ECONNREFUSED");
      if (at.now === "up") return new Response(JSON.stringify({ key: KEY }), { status: 200 });
      return new Response(JSON.stringify({ error: { code: "x" } }), { status: at.now });
    },
  };
}

const quiet = createLogger("error");

async function workspace() {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const made = (await (await owner("/api/app/organizations", { json: { name: "Acme" } })).json()) as {
    organization: { id: string };
  };
  const team = async () =>
    (await (await owner(`/api/app/organizations/${made.organization.id}/team-templates?with=doug`)).json()) as {
      templates: { id: string }[];
      doug?: { id: string };
      dougUnavailable?: { cause: string; retrying: boolean; nextTryAt?: string };
    };
  const instance = async () =>
    (await (await owner("/api/instance")).json()) as {
      dougTeamUnavailable?: string;
      houseTexts?: { state: string; cause?: string; nextTryAt?: string };
    };
  return { team, instance };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

test("with the relay away the API says the team is unavailable and why, and trying again brings it", async () => {
  const { team, instance } = await workspace();
  const r = relay("down");
  unlock = unlockDougTextsThroughRelay({ source, relay: r, db: t?.db as never, log: quiet, askNowMs: 0 });
  await unlock.first;

  const away = await team();
  expect(away.dougUnavailable).toEqual({ cause: "relay_unreachable", retrying: true, nextTryAt: expect.any(String) });
  expect(away.doug).toBeUndefined();
  // The other teams are still listed.
  expect(away.templates.length).toBeGreaterThan(0);
  expect((await instance()).dougTeamUnavailable).toBe("relay_unreachable");

  r.at.now = "up";
  const back = await team();
  expect(back.dougUnavailable).toBeUndefined();
  expect(back.doug?.id).toBe("doug");
  expect((await instance()).dougTeamUnavailable).toBeUndefined();
});

test("a 503 on the way is the relay away, not a refusal: it is asked again by itself, past ten times", async () => {
  const { team } = await workspace();
  const r = relay(503);
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: r,
    db: t?.db as never,
    log: quiet,
    retryMs: 1,
    maxRetryMs: 1,
    askNowMs: 60_000,
  });
  await until(() => r.at.calls > 12);
  expect(dougTeamTrouble()).toBe("relay_unreachable");
  r.at.now = "up";
  await until(() => dougTeamTrouble() === null);
  expect((await team()).doug?.id).toBe("doug");
});

test("a refusal is said as one and not asked again", async () => {
  const { team } = await workspace();
  const r = relay(403);
  unlock = unlockDougTextsThroughRelay({ source, relay: r, db: t?.db as never, log: quiet, retryMs: 1, askNowMs: 0 });
  await unlock.first;
  await Bun.sleep(20);
  expect((await team()).dougUnavailable).toEqual({ cause: "relay_refused", retrying: false });
  expect(r.at.calls).toBe(1);
});

test("a server never given the team says nothing of it", async () => {
  const { team, instance } = await workspace();
  const none = await team();
  expect(none.doug).toBeUndefined();
  expect(none.dougUnavailable).toBeUndefined();
  expect((await instance()).houseTexts).toBeUndefined();
});

test("the screens are told where the texts stand: waiting with why and when next, refused, or ready", async () => {
  const { team, instance } = await workspace();
  const r = relay("down");
  const before = Date.now();
  unlock = unlockDougTextsThroughRelay({ source, relay: r, db: t?.db as never, log: quiet, askNowMs: 60_000 });
  await unlock.first;
  const waiting = (await instance()).houseTexts;
  expect(waiting).toMatchObject({ state: "waiting", cause: "relay_unreachable" });
  const next = Date.parse(waiting?.nextTryAt ?? "");
  expect(next - before).toBeGreaterThanOrEqual(15_000);
  expect(next - before).toBeLessThan(60_000);
  expect((await team()).dougUnavailable?.nextTryAt).toBe(waiting?.nextTryAt as string);
  unlock.stop();

  unlock = unlockDougTextsThroughRelay({ source, relay: relay(403), db: t?.db as never, log: quiet });
  await unlock.first;
  expect((await instance()).houseTexts).toEqual({ state: "refused", cause: "relay_refused" });
  unlock.stop();

  unlock = unlockDougTextsThroughRelay({ source, relay: relay("up"), db: t?.db as never, log: quiet });
  await unlock.first;
  expect((await instance()).houseTexts).toEqual({ state: "ready" });
});

test("the key is asked for one of the server's workspaces; with none yet the team waits and is asked again", async () => {
  // The relay unlocks the house craft only for an installation with a workspace (docs/adr/doug-0135-doug-wallet.md,
  // addendum 2026-12-05).
  const r = relay("up");
  const asked: (string | undefined)[] = [];
  const request = async (_path: string, init?: { org?: string }) => {
    asked.push(init?.org);
    return r.request();
  };
  let org: string | null = null;
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: { request } as never,
    org: async () => org,
    db: undefined as never,
    log: quiet,
    retryMs: 1,
    askNowMs: 0,
  });
  await unlock.first;
  expect(dougTeamTrouble()).toBe("opening");
  expect(r.at.calls).toBe(0);
  org = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  await until(() => r.at.calls > 0);
  await until(() => dougTeamTrouble() === null);
  expect(asked).toEqual([org]);
});

test("while the team is away a business team is offered as basic, and made only for who asks for that", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const made = (await (await owner("/api/app/organizations", { json: { name: "Acme" } })).json()) as {
    organization: { id: string };
  };
  const at = `/api/app/organizations/${made.organization.id}/team-templates`;
  const gallery = async () =>
    ((await (await owner(at)).json()) as { templates: { id: string; basic?: boolean }[] }).templates;
  unlock = unlockDougTextsThroughRelay({ source, relay: relay("down"), db: t.db, log: quiet, askNowMs: 60_000 });
  await unlock.first;
  const away = await gallery();
  expect(away.length).toBeGreaterThan(0);
  expect(away.every((x) => x.basic === true)).toBe(true);

  const id = away[0]?.id as string;
  const unsaid = await owner(`${at}/${id}/use`, { json: {} });
  expect(unsaid.status).toBe(409);
  expect(((await unsaid.json()) as { error: { code: string } }).error.code).toBe("doug_team.away");
  const asked = await owner(`${at}/${id}/use`, { json: { basic: true } });
  expect(asked.status).toBe(200);
  expect(((await asked.json()) as { state: string }).state).toBe("created");

  // With the texts, a business is the Doug team again and nothing is called basic.
  unlock.stop();
  setDougTeamTexts(texts);
  expect((await gallery()).some((x) => x.basic)).toBe(false);
});

/** A workspace's gallery, its agents' handles and the use of one of its cards, as its owner. */
async function galleryWorkspace() {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const made = (await (await owner("/api/app/organizations", { json: { name: "Acme" } })).json()) as {
    organization: { id: string };
  };
  const base = `/api/app/organizations/${made.organization.id}`;
  type Card = { id: string; basic?: boolean; team: { agents: { handle: string }[] } };
  const gallery = async () =>
    ((await (await owner(`${base}/team-templates`)).json()) as { templates: Card[] }).templates;
  const doug = async () =>
    (await (await owner(`${base}/team-templates?with=doug`)).json()) as { doug?: { id: string }; templates: Card[] };
  const handles = async () =>
    ((await (await owner(`${base}/agents`)).json()) as { agents: { handle: string }[] }).agents.map((a) => a.handle);
  const use = (id: string, json: object) => owner(`${base}/team-templates/${id}/use`, { json });
  return { gallery, doug, handles, use };
}

test("the gallery asked beside the Doug team waits for the same try: no basic card next to the team itself", async () => {
  // A server just installed: the first run asks for both at once, as its first workspace is made.
  const { gallery, doug } = await galleryWorkspace();
  const r = relay("down");
  let slow = 0;
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: {
      request: async () => {
        await Bun.sleep(slow);
        return r.request();
      },
    },
    db: t?.db as never,
    log: quiet,
    askNowMs: 0,
  });
  await unlock.first;
  r.at.now = "up";
  slow = 150;
  const [cards, team] = await Promise.all([gallery(), doug()]);
  expect(team.doug?.id).toBe("doug");
  expect(cards.length).toBeGreaterThan(0);
  expect(cards.filter((x) => x.basic)).toEqual([]);
});

test("a basic card tapped after the texts opened makes the team it showed, never the Doug team", async () => {
  const { gallery, handles, use } = await galleryWorkspace();
  unlock = unlockDougTextsThroughRelay({
    source,
    relay: relay("down"),
    db: t?.db as never,
    log: quiet,
    askNowMs: 60_000,
  });
  await unlock.first;
  const card = (await gallery())[0];
  expect(card?.basic).toBe(true);
  const shown = card?.team.agents.map((a) => a.handle) ?? [];
  const before = await handles();

  // The texts open while the card is still on the screen.
  unlock.stop();
  setDougTeamTexts(texts);
  const res = await use(card?.id as string, { basic: true });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { state: string }).state).toBe("created");
  expect((await handles()).filter((h) => !before.includes(h)).sort()).toEqual([...shown].sort());
});
