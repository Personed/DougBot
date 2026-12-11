import { afterEach, describe, expect, test } from "bun:test";
import {
  createPostgresSearchResolver,
  isStatementTimeout,
  SEARCH_TIMEOUT_MS,
  type SearchIndexResolver,
  SearchTimeoutError,
} from "@talos/adapters";
import { type Database, rowsOf, sql } from "@talos/db";
import { drainOutbox, postPersonMessage, searchVisible, ValidationError } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** A database whose every search transaction Postgres cancels for its timeout. */
function timingOut() {
  let transactions = 0;
  const db = {
    transaction: async () => {
      transactions++;
      throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    },
    execute: async () => ({ rows: [] }),
  } as unknown as Database;
  return { db, transactions: () => transactions };
}

describe("a search's time limit", () => {
  test("Postgres's query_canceled is read on the error or its cause", () => {
    expect(isStatementTimeout({ code: "57014" })).toBe(true);
    expect(isStatementTimeout(new Error("x", { cause: { code: "57014" } }))).toBe(true);
    expect(isStatementTimeout({ code: "23505" })).toBe(false);
    expect(isStatementTimeout(null)).toBe(false);
    expect(SEARCH_TIMEOUT_MS).toBe(15_000);
  });

  test("a query cancelled by its timeout becomes SearchTimeoutError", async () => {
    const fake = timingOut();
    const index = await createPostgresSearchResolver(fake.db).forOrg(crypto.randomUUID());
    const err = await index.query({ text: "launch", visibleChannelIds: [crypto.randomUUID()] }).catch((e) => e);
    expect(err).toBeInstanceOf(SearchTimeoutError);
    expect(err.code).toBe("search.timeout");
    expect(fake.transactions()).toBeGreaterThan(0);
  });

  test("a request already gone never reaches the database", async () => {
    const fake = timingOut();
    const index = await createPostgresSearchResolver(fake.db).forOrg(crypto.randomUUID());
    const ac = new AbortController();
    ac.abort();
    const err = await index
      .query({ text: "launch", visibleChannelIds: [crypto.randomUUID()], signal: ac.signal })
      .catch((e) => e);
    expect(err.name).toBe("AbortError");
    expect(fake.transactions()).toBe(0);
  });

  test("the apps get a worded 400: try more specific words", async () => {
    const search: SearchIndexResolver = {
      forOrg: async () => ({
        backend: "fake",
        upsert: async () => {},
        delete: async () => {},
        query: async () => {
          throw new SearchTimeoutError();
        },
      }),
    };
    const err = await searchVisible({ search } as unknown as Parameters<typeof searchVisible>[0], {
      orgId: crypto.randomUUID(),
      text: "launch",
      visibleChannelIds: [],
      sort: "newest",
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.code).toBe("search.timeout");
  });

  test("on PGlite the search runs under its timeout, which ends with its transaction", async () => {
    f = await setup();
    const fx = f;
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "launch window is friday",
    });
    await drainOutbox(fx.db, fx.handlers);
    const deps = { db: fx.db, search: fx.search, gateway: fx.gateway };
    const hits = await searchVisible(deps, { orgId: fx.org.id, text: "launch", visibleChannelIds: [fx.general.id] });
    expect(hits.map((h) => h.snippet)).toEqual(["launch window is friday"]);
    const after = rowsOf<{ statement_timeout: string }>(await fx.db.execute(sql`show statement_timeout`));
    expect(after[0]?.statement_timeout).toBe("0");
  });
});
