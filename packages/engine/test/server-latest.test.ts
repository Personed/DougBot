import { afterEach, beforeEach, expect, test } from "bun:test";
import { createTestDatabase } from "@talos/db/testing";
import {
  checkServerLatest,
  readServerLatest,
  resetServerUpdateCache,
  serverCheckDue,
  serverLatest,
  serverUpdateNotice,
} from "../src";

/** docs/adr/doug-0071-outdated-server-notice.md */

const OLD = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NEW = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SOURCE = "https://github.com/TALOSAPP/talos";

let handle: Awaited<ReturnType<typeof createTestDatabase>>;
beforeEach(async () => {
  resetServerUpdateCache();
  handle = await createTestDatabase();
});
afterEach(async () => {
  await handle.close();
});

const answering = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const latestBody = {
  version: null,
  commit: NEW,
  date: "2026-11-27T12:00:00Z",
  notes: ["Chat: faster replies"],
  behind: 1,
  howTo: { guideUrl: "https://example.org/guide", command: "docker compose pull && docker compose up -d" },
};

test("the official answer needs the server's own commit", async () => {
  expect(await serverLatest({ commit: undefined, version: null, builtAt: undefined, sourceUrl: SOURCE })).toBeNull();
  const same = await serverLatest({ commit: NEW, version: null, builtAt: undefined, sourceUrl: SOURCE, from: NEW });
  expect(same).toMatchObject({ commit: NEW, notes: [], behind: null });
});

test("an answer from elsewhere is read defensively", () => {
  expect(readServerLatest({ commit: "not hex" })).toBeNull();
  expect(readServerLatest(null)).toBeNull();
  const odd = readServerLatest({ commit: NEW, notes: [1, "ok"], howTo: { guideUrl: "javascript:alert(1)" } });
  expect(odd).toMatchObject({
    notes: ["ok"],
    howTo: { guideUrl: "", command: "docker compose pull && docker compose up -d" },
  });
});

test("stored once a day; a failed check keeps what was heard; an updated server hears nothing and checks again", async () => {
  const { db } = handle;
  const now = new Date("2026-11-27T10:00:00Z");
  expect(await serverCheckDue(db, OLD, now)).toBe(true);
  expect(
    await checkServerLatest(db, { url: "https://talos.app", commit: OLD, fetch: answering(latestBody), now }),
  ).toBe("stored");
  expect(await serverCheckDue(db, OLD, new Date("2026-11-28T09:00:00Z"))).toBe(false);
  expect(await serverCheckDue(db, OLD, new Date("2026-11-28T10:00:00Z"))).toBe(true);

  const notice = await serverUpdateNotice(db, { commit: OLD, version: null, sourceUrl: SOURCE });
  expect(notice).toMatchObject({ latest: { commit: NEW }, notes: ["Chat: faster replies"] });

  // The site is down the next day: the notice stays as it was.
  const later = new Date("2026-11-28T11:00:00Z");
  expect(
    await checkServerLatest(db, { url: "https://talos.app", commit: OLD, fetch: answering({}, 500), now: later }),
  ).toBe("failed");
  expect(await serverUpdateNotice(db, { commit: OLD, version: null, sourceUrl: SOURCE })).toEqual(notice);

  // Updated to the newest: nothing to say, and the next look asks again at once.
  expect(await serverUpdateNotice(db, { commit: NEW, version: null, sourceUrl: SOURCE })).toBeNull();
  expect(await serverCheckDue(db, NEW, later)).toBe(true);
  // A server that doesn't know its commit (run from source, `DOUG_COMMIT` unset) can't tell it is older: it may run
  // that very code. It is never told of a new version, whatever its date says.
  expect(await serverUpdateNotice(db, { commit: undefined, version: null, sourceUrl: SOURCE })).toBeNull();
  expect(await serverUpdateNotice(db, { commit: "", version: null, sourceUrl: SOURCE })).toBeNull();
  expect(
    await serverUpdateNotice(db, {
      commit: undefined,
      version: null,
      sourceUrl: SOURCE,
      builtAt: "2020-01-01T00:00:00Z",
    }),
  ).toBeNull();
});

test("an image newer than what the site runs is not told of a new version", async () => {
  const { db } = handle;
  const latest = { version: "2026.11.27", commit: NEW, date: "2026-11-27T10:00:00Z", notes: [] };
  const fetch = (async () => new Response(JSON.stringify(latest))) as unknown as typeof globalThis.fetch;
  await checkServerLatest(db, { url: "https://talos.app", commit: OLD, fetch });
  const ask = (builtAt: string | undefined) =>
    serverUpdateNotice(db, { commit: OLD, version: null, sourceUrl: SOURCE, builtAt });
  expect(await ask("2026-11-28T08:00:00-03:00")).toBeNull();
  expect(await ask("2026-11-26T08:00:00Z")).not.toBeNull();
  // An image that doesn't say its date goes by the commit, as before.
  expect(await ask(undefined)).not.toBeNull();
});

test("a server held on a version gets the command that takes its pin out, whatever the newest says", async () => {
  const { db } = handle;
  await checkServerLatest(db, { url: "https://talos.app", commit: OLD, fetch: answering(latestBody) });
  const notice = (image?: string) =>
    serverUpdateNotice(db, { commit: OLD, version: null, sourceUrl: SOURCE, ...(image ? { image } : {}) });
  for (const image of [
    undefined,
    "ghcr.io/talosapp/talos:latest",
    "ghcr.io/talosapp/talos:edge",
    "localhost:5000/talos",
  ]) {
    expect((await notice(image))?.howTo).toEqual(latestBody.howTo);
  }
  for (const image of ["ghcr.io/talosapp/talos:doug-2d4a65f", "ghcr.io/talosapp/talos@sha256:abc", "agentes:current"]) {
    expect((await notice(image))?.howTo).toEqual({
      guideUrl: latestBody.howTo.guideUrl,
      command: "sed -i.bak '/^TALOS_IMAGE=/d' .env && docker compose pull && docker compose up -d",
      pinned: true,
    });
  }
});
