import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { createMemoryRateLimiter } from "@talos/adapters";
import { type Database, eq, like, schema } from "@talos/db";
import { createTestDatabase } from "@talos/db/testing";
import { desktopChallenge } from "../src/desktop-sign-in";
import {
  type GoogleClaims,
  type GoogleSignIn,
  googleRelayRoutes,
  RELAY_CALLBACK_PATH,
  relayReturnOrigin,
} from "../src/routes/google-relay";
import { browser, createTestServer, type TestServer } from "./harness";

/**
 * Google sign-in through TALOS's site (docs/adr/doug-0061-google-relay.md): the site's relay (start, Google's
 * return, the ticket traded once) and a server signing in through it under its own sign-up rules.
 */

const CLIENT_ID = "relay-client.apps.googleusercontent.com";
const BROKER = "https://talos.app";
const SERVER = "https://acme.example";
const RETURN = `${SERVER}${RELAY_CALLBACK_PATH}`;
const key = () => randomBytes(32).toString("base64url");
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Google as the relay sees it: the authorization URL carries the relay's state and nonce; the code says who. */
function fakeGoogle(who: (nonce: string) => GoogleClaims | null = (nonce) => claimsFor("ana@acme.test", nonce)) {
  const nonces = new Map<string, string>();
  const google: GoogleSignIn = {
    async authorizationUrl({ state, nonce, redirectURI }) {
      nonces.set(state, nonce);
      return new URL(
        `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ state, redirect_uri: redirectURI })}`,
      );
    },
    async claims({ code, nonce }) {
      return code === "good-code" ? who(nonce) : null;
    },
  };
  return { google, nonces };
}

function claimsFor(email: string, nonce: string, extra: Partial<GoogleClaims> = {}): GoogleClaims {
  return {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: `google-${email}`,
    email,
    email_verified: true,
    name: "Ana",
    picture: "https://lh3.googleusercontent.com/a/ana",
    nonce,
    ...extra,
  };
}

function broker(db: Database, google: GoogleSignIn) {
  return googleRelayRoutes({
    db,
    publicUrl: BROKER,
    clientId: CLIENT_ID,
    google,
    rateLimiter: createMemoryRateLimiter(),
  });
}

type Broker = ReturnType<typeof broker>;

/** The relay's start then Google's return: where the browser is sent back to, with the client's verifier. */
async function signInAtBroker(app: Broker, input: { return?: string; state?: string; code?: string } = {}) {
  const verifier = key();
  const state = input.state ?? key();
  const start = await app.request(
    `/start?${new URLSearchParams({ return: input.return ?? RETURN, state, code_challenge: s256(verifier) })}`,
  );
  expect(start.status).toBe(302);
  const google = new URL(start.headers.get("location") ?? "");
  expect(google.searchParams.get("redirect_uri")).toBe(`${BROKER}/api/google-relay/callback`);
  const relayState = google.searchParams.get("state") ?? "";
  const back = await app.request(
    `/callback?${new URLSearchParams({ code: input.code ?? "good-code", state: relayState })}`,
  );
  return { back, verifier, state };
}

const redeem = (app: Broker, body: Record<string, unknown>, origin = SERVER) =>
  app.request("/redeem", {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify(body),
  });

describe("the relay on TALOS's site", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await createTestDatabase());
  });
  afterEach(async () => {
    await close();
  });

  test("only an https server's own callback, exactly, may be the way back", async () => {
    expect(relayReturnOrigin(RETURN)).toBe(SERVER);
    for (const bad of [
      `http://acme.example${RELAY_CALLBACK_PATH}`,
      `${SERVER}/api/auth/callback/google`,
      `${SERVER}${RELAY_CALLBACK_PATH}/x`,
      `https://eve:pw@acme.example${RELAY_CALLBACK_PATH}`,
      `${RETURN}?next=https://evil.example`,
      `${RETURN}#frag`,
      `javascript:alert(1)`,
      "/api/auth/google-relay/callback",
      "",
    ]) {
      expect(relayReturnOrigin(bad)).toBeNull();
    }
    const app = broker(db, fakeGoogle().google);
    const challenge = s256(key());
    const start = (q: Record<string, string>) => app.request(`/start?${new URLSearchParams(q)}`);
    expect(
      (await start({ return: `http://acme.example${RELAY_CALLBACK_PATH}`, state: key(), code_challenge: challenge }))
        .status,
    ).toBe(400);
    expect((await start({ return: `${RETURN}?x=1`, state: key(), code_challenge: challenge })).status).toBe(400);
    expect((await start({ return: RETURN, state: "short", code_challenge: challenge })).status).toBe(400);
    expect((await start({ return: RETURN, state: key(), code_challenge: "nope" })).status).toBe(400);
    expect(
      (await start({ return: RETURN, state: key(), code_challenge: challenge, code_challenge_method: "plain" })).status,
    ).toBe(400);
    // Nothing kept for a refused start.
    expect(await db.select().from(schema.verifications)).toEqual([]);
  });

  test("Google's return becomes a ticket for the asking server, traded once with its verifier", async () => {
    const app = broker(db, fakeGoogle().google);
    const { back, verifier, state } = await signInAtBroker(app);
    expect(back.status).toBe(302);
    const to = new URL(back.headers.get("location") ?? "");
    expect(`${to.origin}${to.pathname}`).toBe(RETURN);
    expect(to.searchParams.get("state")).toBe(state);
    const ticket = to.searchParams.get("ticket") ?? "";
    // Only its hash is kept, and the pending sign-in is gone.
    const rows = await db.select().from(schema.verifications);
    expect(rows.map((r) => r.identifier)).toEqual([`google-relay:ticket:${sha256(ticket)}`]);
    expect(rows[0]?.value).not.toContain(ticket);

    const res = await redeem(app, { ticket, code_verifier: verifier, origin: SERVER });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sub: "google-ana@acme.test",
      email: "ana@acme.test",
      emailVerified: true,
      name: "Ana",
      image: "https://lh3.googleusercontent.com/a/ana",
    });
    // Single use, and nothing left behind.
    expect((await redeem(app, { ticket, code_verifier: verifier, origin: SERVER })).status).toBe(400);
    expect(await db.select().from(schema.verifications)).toEqual([]);
  });

  test("a ticket is refused with another verifier, for another server, or once expired", async () => {
    const app = broker(db, fakeGoogle().google);
    const { back, verifier } = await signInAtBroker(app);
    const ticket = new URL(back.headers.get("location") ?? "").searchParams.get("ticket") ?? "";
    expect((await redeem(app, { ticket, code_verifier: key(), origin: SERVER })).status).toBe(400);
    expect((await redeem(app, { ticket, code_verifier: verifier, origin: "https://evil.example" })).status).toBe(400);
    expect((await redeem(app, { ticket, code_verifier: verifier }, "https://evil.example")).status).toBe(400);
    expect((await redeem(app, { ticket, code_verifier: verifier, origin: `${SERVER}/` })).status).toBe(400);
    expect((await redeem(app, { ticket, code_verifier: verifier, origin: "http://acme.example" })).status).toBe(400);
    // Still there for its own server until it expires.
    await db
      .update(schema.verifications)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(like(schema.verifications.identifier, "google-relay:ticket:%"));
    expect((await redeem(app, { ticket, code_verifier: verifier, origin: SERVER })).status).toBe(400);

    // The Origin header alone names the server when the body doesn't.
    const again = await signInAtBroker(app);
    const second = new URL(again.back.headers.get("location") ?? "").searchParams.get("ticket") ?? "";
    expect((await redeem(app, { ticket: second, code_verifier: again.verifier })).status).toBe(200);
  });

  test("an address Google didn't confirm, or a token not for this client, makes no ticket", async () => {
    const unverified = broker(
      db,
      fakeGoogle((nonce) => claimsFor("ana@acme.test", nonce, { email_verified: false })).google,
    );
    const a = await signInAtBroker(unverified);
    const back = new URL(a.back.headers.get("location") ?? "");
    expect(back.searchParams.get("error")).toBe("email_not_verified");
    expect(back.searchParams.get("state")).toBe(a.state);
    expect(back.searchParams.get("ticket")).toBeNull();

    const otherClient = broker(db, fakeGoogle((nonce) => claimsFor("ana@acme.test", nonce, { aud: "other" })).google);
    const b = await signInAtBroker(otherClient);
    expect(new URL(b.back.headers.get("location") ?? "").searchParams.get("error")).toBe("unable_to_get_user_info");

    const replayed = broker(db, fakeGoogle(() => claimsFor("ana@acme.test", "another-sign-in")).google);
    const c = await signInAtBroker(replayed);
    expect(new URL(c.back.headers.get("location") ?? "").searchParams.get("error")).toBe("unable_to_get_user_info");

    const refused = await signInAtBroker(broker(db, fakeGoogle().google), { code: "bad-code" });
    expect(new URL(refused.back.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid_code");
    expect(await db.select().from(schema.verifications)).toEqual([]);

    // A return for no pending sign-in goes nowhere.
    const lost = await broker(db, fakeGoogle().google).request(`/callback?code=good-code&state=${key()}`);
    expect(lost.status).toBe(400);
  });
});

describe("a server signing in through the relay", () => {
  let t: TestServer;
  afterEach(async () => {
    const current = t;
    t = undefined as unknown as TestServer;
    await current?.close();
  });

  /** A server at SERVER whose relay is a broker on its own database, reached through `fetch`. */
  async function serverWithRelay(env: Record<string, string> = {}, who?: (nonce: string) => GoogleClaims | null) {
    const relayDb = await createTestDatabase();
    const app = broker(relayDb.db, fakeGoogle(who).google);
    const redeemed: string[] = [];
    const relayFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url !== `${BROKER}/api/google-relay/redeem`) throw new Error(`unexpected fetch: ${url}`);
      redeemed.push(url);
      return app.request("/redeem", init);
    }) as typeof fetch;
    t = await createTestServer({ env: { PUBLIC_URL: SERVER, ...env }, googleRelayFetch: relayFetch });
    const closeServer = t.close;
    t.close = async () => {
      await closeServer();
      await relayDb.close();
    };
    return { app, redeemed };
  }

  /** "Continue with Google" through the relay: where the browser lands back on the server, and that browser. */
  async function continueWithGoogle(app: Broker, redirect = "/org/start", more: Record<string, string> = {}) {
    const web = browser(t);
    const start = await web(`/api/auth/google-relay/start?${new URLSearchParams({ redirect, ...more })}`);
    expect(start.status).toBe(302);
    const toRelay = new URL(start.headers.get("location") ?? "");
    expect(`${toRelay.origin}${toRelay.pathname}`).toBe(`${BROKER}/api/google-relay/start`);
    expect(toRelay.searchParams.get("return")).toBe(RETURN);
    const atRelay = await app.request(`/start?${toRelay.searchParams}`);
    const relayState = new URL(atRelay.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const back = new URL(
      (await app.request(`/callback?code=good-code&state=${relayState}`)).headers.get("location") ?? "",
    );
    const landed = await web(`${back.pathname}${back.search}`);
    expect(landed.status).toBe(302);
    return { location: landed.headers.get("location") ?? "", web, back };
  }

  const session = async (web: ReturnType<typeof browser>) =>
    (await (await web("/api/auth/get-session")).json()) as { user?: { email: string } } | null;

  test("the sign-in page offers Google through the relay only where it is on", async () => {
    await serverWithRelay();
    const config = await (await t.app.request("/api/app/auth-config")).json();
    expect(config).toMatchObject({ googleRelay: true, socialProviders: { google: false } });
    await t.close();
    t = await createTestServer({ env: { PUBLIC_URL: SERVER, GOOGLE_RELAY_URL: "off" } });
    expect(await (await t.app.request("/api/app/auth-config")).json()).toMatchObject({ googleRelay: false });
    expect((await t.app.request("/api/auth/google-relay/start")).status).toBe(404);
    await t.close();
    t = await createTestServer({ env: { PUBLIC_URL: SERVER, GOOGLE_CLIENT_ID: "own", GOOGLE_CLIENT_SECRET: "own" } });
    expect(await (await t.app.request("/api/app/auth-config")).json()).toMatchObject({
      googleRelay: false,
      socialProviders: { google: true },
    });
    await t.close();
    // The relay can only send people back to an https address.
    t = await createTestServer({ env: { PUBLIC_URL: "http://localhost:3000" } });
    expect(await (await t.app.request("/api/app/auth-config")).json()).toMatchObject({ googleRelay: false });
  });

  test("a return without this browser's state is refused before the relay is asked", async () => {
    const { app, redeemed } = await serverWithRelay();
    const stranger = browser(t);
    const none = await stranger(`/api/auth/google-relay/callback?ticket=${key()}&state=${key()}`);
    expect(none.headers.get("location")).toBe(`${SERVER}/login?error=state_mismatch`);

    // A ticket made for another browser's sign-in, landed in this one.
    const web = browser(t);
    await web("/api/auth/google-relay/start?redirect=/");
    const other = await continueWithGoogle(app);
    const swapped = await web(`/api/auth/google-relay/callback?${other.back.searchParams}`);
    expect(swapped.headers.get("location")).toBe(`${SERVER}/login?error=state_mismatch`);
    expect(redeemed).toHaveLength(1);
  });

  test("the account with that confirmed address signs in, and Google is linked to it", async () => {
    const { app } = await serverWithRelay();
    const { internalAdapter } = await t.auth.$context;
    const ana = await internalAdapter.createUser(
      { name: "Ana", email: "ana@acme.test", emailVerified: true },
      { method: "email-password" },
    );
    const { location, web } = await continueWithGoogle(app, "/org/start?tab=1");
    expect(location).toBe("/org/start?tab=1");
    expect((await session(web))?.user?.email).toBe("ana@acme.test");
    const accounts = await t.db.select().from(schema.accounts).where(eq(schema.accounts.userId, ana.id));
    expect(accounts.map((a) => [a.providerId, a.accountId])).toEqual([["google", "google-ana@acme.test"]]);
    // Again: the same account, no other.
    const again = await continueWithGoogle(app);
    expect((await session(again.web))?.user?.email).toBe("ana@acme.test");
    expect(await t.db.select().from(schema.users)).toHaveLength(1);
  });

  test("an account whose own address isn't confirmed isn't joined", async () => {
    const { app } = await serverWithRelay();
    const { internalAdapter } = await t.auth.$context;
    await internalAdapter.createUser({ name: "Ana", email: "ana@acme.test" }, { method: "email-password" });
    const { location, web } = await continueWithGoogle(app);
    expect(location).toBe(`${SERVER}/login?error=account_not_linked&email=ana%40acme.test`);
    expect(await session(web)).toBeNull();
  });

  test("the first account on an open server is made, as with Google's own sign-in", async () => {
    const { app } = await serverWithRelay();
    const { location, web } = await continueWithGoogle(app);
    expect(location).toBe("/org/start");
    expect((await session(web))?.user?.email).toBe("ana@acme.test");
    const [user] = await t.db.select().from(schema.users);
    expect(user).toMatchObject({ email: "ana@acme.test", emailVerified: true });
  });

  test("an invite-only server refuses a new address with the same screen", async () => {
    const { app } = await serverWithRelay({}, (nonce) => claimsFor("bia@acme.test", nonce));
    const { internalAdapter } = await t.auth.$context;
    await internalAdapter.createUser(
      { name: "Ana", email: "ana@acme.test", emailVerified: true },
      { method: "email-password" },
    );
    const { location, web } = await continueWithGoogle(app);
    expect(location).toBe(`${SERVER}/login?error=SIGNUP_CLOSED`);
    expect(await session(web)).toBeNull();
    expect((await t.db.select().from(schema.users)).map((u) => u.email)).toEqual(["ana@acme.test"]);
  });

  test("a server that waits for its owner's link never gets its owner through Google", async () => {
    const { app } = await serverWithRelay({
      OWNER_CLAIM_SHA256: sha256("claim-token-0123456789abcdefghijklmnopqrstu"),
    });
    const { location, web } = await continueWithGoogle(app);
    expect(location).toBe(`${SERVER}/login?error=OWNER_CLAIM_REQUIRED`);
    expect(await session(web)).toBeNull();
    expect(await t.db.select().from(schema.users)).toEqual([]);
  });

  test("an answer that says the address isn't confirmed signs no one in", async () => {
    const lying = (async () =>
      Response.json({
        sub: "s",
        email: "ana@acme.test",
        emailVerified: false,
        name: "Ana",
      })) as unknown as typeof fetch;
    t = await createTestServer({ env: { PUBLIC_URL: SERVER }, googleRelayFetch: lying });
    const web = browser(t);
    const start = await web("/api/auth/google-relay/start?redirect=/");
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const landed = await web(`/api/auth/google-relay/callback?ticket=${key()}&state=${state}`);
    expect(landed.headers.get("location")).toBe(`${SERVER}/login?error=email_not_verified`);
    expect(await t.db.select().from(schema.users)).toEqual([]);
  });
});

/**
 * The phone app's "Continue with Google" through the relay (docs/adr/doug-0061-google-relay.md, addendum 2026-12-07):
 * started with the app's challenge and a link into it, it leaves no session in the browser and goes back to the app
 * with a one-time code the app trades with its verifier, as the phone's own provider sign-ins do.
 */
describe("the phone app signing in through the relay", () => {
  let t: TestServer;
  afterEach(async () => {
    const current = t;
    t = undefined as unknown as TestServer;
    await current?.close();
  });

  const APP = "talos:///";
  const PHONE = { origin: null, headers: { "x-agentes-client": "mobile" } };

  async function phoneServer(who?: (nonce: string) => GoogleClaims | null) {
    const relayDb = await createTestDatabase();
    const app = broker(relayDb.db, fakeGoogle(who).google);
    const relayFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
      app.request("/redeem", init)) as typeof fetch;
    t = await createTestServer({ env: { PUBLIC_URL: SERVER }, googleRelayFetch: relayFetch });
    const closeServer = t.close;
    t.close = async () => {
      await closeServer();
      await relayDb.close();
    };
    return app;
  }

  /** The system browser's whole trip, from the app's start to the link back into the app. */
  async function onPhone(app: Broker, challenge: string) {
    const web = browser(t);
    const start = await web(`/api/auth/google-relay/start?${new URLSearchParams({ redirect: APP, challenge })}`);
    const toRelay = new URL(start.headers.get("location") ?? "");
    const atRelay = await app.request(`/start?${toRelay.searchParams}`);
    const relayState = new URL(atRelay.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const back = new URL(
      (await app.request(`/callback?code=good-code&state=${relayState}`)).headers.get("location") ?? "",
    );
    const landed = await web(`${back.pathname}${back.search}`);
    expect(landed.status).toBe(302);
    return { link: new URL(landed.headers.get("location") ?? ""), web, cookies: landed.headers.getSetCookie() };
  }

  const pair = () => {
    const verifier = key();
    return { verifier, challenge: desktopChallenge(verifier) };
  };

  const redeem = async (verifier: string, code: string) => {
    const phone = browser(t);
    const res = await phone("/api/auth/phone/redeem", { json: { verifier, code }, ...PHONE });
    return { body: (await res.json()) as { signedIn: boolean; error?: string }, phone };
  };

  test("the browser goes back to the app with a code, and keeps no session", async () => {
    const app = await phoneServer();
    const { verifier, challenge } = pair();
    const { link, web, cookies } = await onPhone(app, challenge);
    expect(`${link.protocol}//${link.pathname}`).toBe(APP);
    const code = link.searchParams.get("phone_code") ?? "";
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookies.some((c) => c.includes("session_token=") && !c.includes("Max-Age=0"))).toBe(false);
    expect(await (await web("/api/auth/get-session")).json()).toBeNull();

    const { body, phone } = await redeem(verifier, code);
    expect(body).toEqual({ signedIn: true });
    const session = (await (await phone("/api/auth/get-session", PHONE)).json()) as { user?: { email: string } };
    expect(session.user?.email).toBe("ana@acme.test");
  });

  test("the code is worth nothing with another verifier, and is spent once tried", async () => {
    const app = await phoneServer();
    const { challenge } = pair();
    const { link } = await onPhone(app, challenge);
    const code = link.searchParams.get("phone_code") ?? "";
    expect((await redeem(key(), code)).body).toEqual({ signedIn: false });
    expect((await redeem(key(), code)).body).toEqual({ signedIn: false });
  });

  test("a refusal goes back to the app too, which says why", async () => {
    const app = await phoneServer((nonce) => claimsFor("bia@acme.test", nonce));
    const { internalAdapter } = await t.auth.$context;
    await internalAdapter.createUser(
      { name: "Ana", email: "ana@acme.test", emailVerified: true },
      { method: "email-password" },
    );
    const { verifier, challenge } = pair();
    const { link } = await onPhone(app, challenge);
    expect(`${link.protocol}//${link.pathname}`).toBe(APP);
    expect((await redeem(verifier, link.searchParams.get("phone_code") ?? "")).body).toEqual({
      signedIn: false,
      error: "SIGNUP_CLOSED",
    });
  });

  test("a link into the app needs the app's challenge, and a web address never takes one", async () => {
    const app = await phoneServer();
    // No challenge: the app link is no way back, the sign-in lands on the site's start.
    const web = browser(t);
    const start = await web(`/api/auth/google-relay/start?${new URLSearchParams({ redirect: APP })}`);
    expect(start.status).toBe(302);
    const site = await (async () => {
      const toRelay = new URL(start.headers.get("location") ?? "");
      const atRelay = await app.request(`/start?${toRelay.searchParams}`);
      const relayState = new URL(atRelay.headers.get("location") ?? "").searchParams.get("state") ?? "";
      const back = new URL(
        (await app.request(`/callback?code=good-code&state=${relayState}`)).headers.get("location") ?? "",
      );
      return (await web(`${back.pathname}${back.search}`)).headers.get("location");
    })();
    expect(site).toBe("/");
    // A challenge with a web address: the web's sign-in, a session in that browser.
    const { challenge } = pair();
    const elsewhere = await web(
      `/api/auth/google-relay/start?${new URLSearchParams({ redirect: "https://evil.example/", challenge })}`,
    );
    expect(elsewhere.status).toBe(302);
  });
});
