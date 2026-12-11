import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/**
 * Jev's courtesy week (docs/adr/doug-0105-jev-courtesy-relay.md), end to end: one test server plays TALOS's site
 * (the relay, with its own Jev key) and another the self-hosted installation, whose ticket trade reaches the first.
 */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

const RELAY_KEY = "ts_live_talos_relay_7a1e";

/** A fake TypeSafe: records the key each call came with. */
function typesafe() {
  const keys: string[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    keys.push(new Headers(init.headers).get("authorization") ?? "");
    return Response.json({ answers: { ok: { noul: 1 } }, model: "jev-1.14" });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, keys };
}

async function relayServer() {
  const ts = typesafe();
  const t = await createTestServer({
    env: { ALLOW_SIGNUP: "true", JEV_RELAY_SERVE: "true", TYPESAFE_API_KEY: RELAY_KEY },
    jevFetch: ts.fetch,
    jevRelayFetch: ts.fetch,
  });
  servers.push(t);
  return { t, ts };
}

/** A TALOS account on the relay, with its address confirmed. */
async function talosAccount(t: TestServer, email: string) {
  const b = browser(t);
  await signUp(b, email);
  await t.db.update(schema.users).set({ emailVerified: true }).where(eq(schema.users.email, email));
  return b;
}

test("the relay: a confirmed account consents, the ticket is traded once, and Jev answers on TALOS's key", async () => {
  const { t, ts } = await relayServer();
  const account = await talosAccount(t, "dono@exemplo.com");
  expect(await (await account("/api/app/jev-relay/trial")).json()).toEqual({ trial: null, days: 7 });

  const verifier = "v".repeat(43);
  const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
  const res = await account("/api/app/jev-relay/grant", {
    json: {
      return: "http://casa.local:3000/api/app/jev/trial/callback",
      state: "s".repeat(43),
      codeChallenge: challenge,
    },
  });
  expect(res.status).toBe(200);
  const { redirect } = (await res.json()) as { redirect: string };
  const ticket = new URL(redirect).searchParams.get("ticket");

  const trade = (body: unknown) =>
    t.app.request("/api/jev-relay/v1/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const traded = await trade({ ticket, code_verifier: verifier, origin: "http://casa.local:3000" });
  expect(traded.status).toBe(200);
  const { token, email } = (await traded.json()) as { token: string; email: string };
  expect(email).toBe("dono@exemplo.com");
  expect((await trade({ ticket, code_verifier: verifier, origin: "http://casa.local:3000" })).status).toBe(400);

  const ask = (bearer: string | null, body: unknown = { model: "jev-latest", state: "x", questions: { a: {} } }) =>
    t.app.request("/api/jev-relay/v1/systemone", {
      method: "POST",
      headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
    });
  const answered = await ask(token);
  expect(answered.status).toBe(200);
  expect(await answered.json()).toMatchObject({ answers: { ok: { noul: 1 } } });
  expect(ts.keys.at(-1)).toBe(`Bearer ${RELAY_KEY}`);
  expect((await ask(null)).status).toBe(401);
  expect((await ask(token, { model: "gpt-6", questions: {} })).status).toBe(400);

  const [row] = await t.db.select().from(schema.jevRelayTrials);
  expect(row?.calls).toBe(1);

  // Day 8: the calls stop, and the account can't start another week.
  await t.db.update(schema.jevRelayTrials).set({ endsAt: new Date(Date.now() - 1000) });
  const ended = await ask(token);
  expect(ended.status).toBe(402);
  expect(await ended.json()).toMatchObject({ error: { code: "jev_trial_ended" } });
  const again = await account("/api/app/jev-relay/grant", {
    json: {
      return: "http://casa.local:3000/api/app/jev/trial/callback",
      state: "s".repeat(43),
      codeChallenge: challenge,
    },
  });
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ error: { code: "jev_trial_ended" } });
});

test("the relay refuses an address nobody confirmed, and isn't there without JEV_RELAY_SERVE", async () => {
  const { t } = await relayServer();
  const b = browser(t);
  await signUp(b, "novo@exemplo.com");
  const res = await b("/api/app/jev-relay/grant", {
    json: {
      return: "http://casa.local:3000/api/app/jev/trial/callback",
      state: "s".repeat(43),
      codeChallenge: "c".repeat(43),
    },
  });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: { code: "email_not_verified" } });

  const plain = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  servers.push(plain);
  const p = browser(plain);
  await signUp(p, "dono@exemplo.com");
  expect((await p("/api/app/jev-relay/trial")).status).toBe(404);
  expect((await plain.app.request("/api/jev-relay/v1/redeem", { method: "POST" })).status).toBe(404);
});

test("the installation: its owner starts the week, consents on TALOS, and Jev runs on it", async () => {
  const relay = await relayServer();
  const account = await talosAccount(relay.t, "dono@exemplo.com");
  // The installation reaches TALOS's site by the relay's address; here, the relay test server.
  const toRelay = (async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    return relay.t.app.request(`${pathname}${search}`, init);
  }) as unknown as typeof fetch;
  const inst = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, jevRelayFetch: toRelay });
  servers.push(inst);
  const owner = browser(inst);
  await signUp(owner, "admin@casa.local");
  const other = browser(inst);
  await signUp(other, "outra@casa.local");

  expect(await (await owner("/api/app/jev")).json()).toMatchObject({ source: null, trial: null, trialOffered: true });
  expect((await other("/api/app/jev/trial/start", { json: {} })).status).toBe(404);

  const started = await owner("/api/app/jev/trial/start", { json: { redirect: "/settings?sec=ai" } });
  expect(started.status).toBe(200);
  const consent = new URL(((await started.json()) as { url: string }).url);
  expect(consent.origin).toBe("https://talos.app");
  expect(consent.pathname).toBe("/jev-cortesia");

  const granted = await account("/api/app/jev-relay/grant", {
    json: {
      return: consent.searchParams.get("return"),
      state: consent.searchParams.get("state"),
      codeChallenge: consent.searchParams.get("code_challenge"),
    },
  });
  expect(granted.status).toBe(200);
  const back = new URL(((await granted.json()) as { redirect: string }).redirect);

  // Someone else's browser can't finish it: the state lives in the owner's.
  const stolen = await other(`${back.pathname}${back.search}`);
  expect(stolen.status).toBe(404);

  const done = await owner(`${back.pathname}${back.search}`);
  expect(done.status).toBe(302);
  expect(done.headers.get("location")).toBe("/settings?sec=ai&jev_trial=started");
  const view = await (await owner("/api/app/jev")).json();
  expect(view).toMatchObject({
    source: "trial",
    via: "relay",
    state: "ok",
    trial: { email: "dono@exemplo.com", ended: false },
    trialOffered: false,
  });

  // The same ticket twice: the second finds nothing.
  const twice = await owner(`${back.pathname}${back.search}`);
  expect(twice.headers.get("location")).toBe("/?jev_trial=expired");

  expect(await (await owner("/api/app/jev/trial", { method: "DELETE" })).json()).toMatchObject({
    source: null,
    trial: null,
  });
});
