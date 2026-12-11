import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { eq, schema } from "@talos/db";
import {
  authenticateJevTrial,
  callJev,
  createJevKey,
  createLocalKeyWrapper,
  grantJevTrial,
  JEV_TRIAL_CALLBACK_PATH,
  jevRelayRequest,
  jevTrialOf,
  jevTrialReturnOrigin,
  redeemJevTrialTicket,
} from "../src";
import { addUser, type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const DAY = 86_400_000;
const ORIGIN = "http://casa.local:3000";
const RETURN = `${ORIGIN}${JEV_TRIAL_CALLBACK_PATH}`;
const T0 = new Date("2026-12-01T12:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY);

/** What the installation keeps for one try: a state and a verifier, and the challenge it sends. */
function asking() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    state: randomBytes(32).toString("base64url"),
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

const ticketOf = (redirect: string) => new URL(redirect).searchParams.get("ticket") ?? "";

/** The account consents, and the installation trades the ticket: the week's credentials. */
async function startWeek(who: { userId: string; email: string }, now = T0) {
  const ask = asking();
  const granted = await grantJevTrial(
    f.db,
    { ...who, emailVerified: true, returnUrl: RETURN, state: ask.state, challenge: ask.challenge },
    now,
  );
  const redeemed = await redeemJevTrialTicket(
    f.db,
    { ticket: ticketOf(granted.redirect), verifier: ask.verifier, origin: ORIGIN },
    now,
  );
  if (!redeemed) throw new Error("not redeemed");
  return { granted, redeemed, ask };
}

describe("the courtesy week at the relay", () => {
  test("consent, ticket and credentials: seven days from the start, the ticket used once", async () => {
    f = await setup();
    const who = { userId: f.owner.id, email: f.owner.email };
    expect(await jevTrialOf(f.db, who, T0)).toBeNull();
    const ask = asking();
    const granted = await grantJevTrial(
      f.db,
      { ...who, emailVerified: true, returnUrl: RETURN, state: ask.state, challenge: ask.challenge },
      T0,
    );
    const back = new URL(granted.redirect);
    expect(`${back.origin}${back.pathname}`).toBe(RETURN);
    expect(back.searchParams.get("state")).toBe(ask.state);
    expect(granted.trial).toEqual({
      startedAt: T0.toISOString(),
      endsAt: at(7).toISOString(),
      ended: false,
      origin: ORIGIN,
    });
    const ticket = ticketOf(granted.redirect);
    // Another verifier, another origin: refused, and the ticket stays for the right one.
    expect(await redeemJevTrialTicket(f.db, { ticket, verifier: asking().verifier, origin: ORIGIN }, T0)).toBeNull();
    expect(
      await redeemJevTrialTicket(f.db, { ticket, verifier: ask.verifier, origin: "http://outro:3000" }, T0),
    ).toBeNull();
    const redeemed = await redeemJevTrialTicket(f.db, { ticket, verifier: ask.verifier, origin: ORIGIN }, T0);
    expect(redeemed).toMatchObject({ endsAt: at(7).toISOString(), email: f.owner.email.toLowerCase() });
    expect(await redeemJevTrialTicket(f.db, { ticket, verifier: ask.verifier, origin: ORIGIN }, T0)).toBeNull();

    const trial = await authenticateJevTrial(f.db, `Bearer ${redeemed?.token}`, at(3));
    expect(typeof trial === "object" && trial.email).toBe(f.owner.email.toLowerCase());
    expect(await authenticateJevTrial(f.db, `Bearer ${redeemed?.token}x`, at(3))).toBe("unauthorized");
    expect(await authenticateJevTrial(f.db, "Bearer nothing", at(3))).toBe("unauthorized");
  });

  test("a ticket past its two minutes is gone", async () => {
    f = await setup();
    const ask = asking();
    const granted = await grantJevTrial(
      f.db,
      {
        userId: f.owner.id,
        email: f.owner.email,
        emailVerified: true,
        returnUrl: RETURN,
        state: ask.state,
        challenge: ask.challenge,
      },
      T0,
    );
    const late = new Date(T0.getTime() + 3 * 60_000);
    expect(
      await redeemJevTrialTicket(
        f.db,
        { ticket: ticketOf(granted.redirect), verifier: ask.verifier, origin: ORIGIN },
        late,
      ),
    ).toBeNull();
  });

  test("consenting again keeps the dates, and only the last installation calls", async () => {
    f = await setup();
    const who = { userId: f.owner.id, email: f.owner.email };
    const first = await startWeek(who);
    const second = await startWeek(who, at(2));
    expect(second.redeemed.endsAt).toBe(at(7).toISOString());
    expect(await authenticateJevTrial(f.db, first.redeemed.token, at(2))).toBe("unauthorized");
    expect(typeof (await authenticateJevTrial(f.db, second.redeemed.token, at(2)))).toBe("object");
  });

  test("on day 8 the calls stop, and the account (or its address) never gets another week", async () => {
    f = await setup();
    const who = { userId: f.owner.id, email: f.owner.email };
    const { redeemed } = await startWeek(who);
    expect(await authenticateJevTrial(f.db, redeemed.token, at(7))).toBe("ended");
    const ask = asking();
    const again = { emailVerified: true, returnUrl: RETURN, state: ask.state, challenge: ask.challenge };
    await expect(grantJevTrial(f.db, { ...who, ...again }, at(8))).rejects.toMatchObject({ code: "jev_trial_ended" });
    // A new account with the same address, after the first was deleted.
    const newcomer = await addUser(f.db, "bia");
    await expect(
      grantJevTrial(f.db, { ...again, userId: newcomer.id, email: f.owner.email.toUpperCase() }, at(8)),
    ).rejects.toMatchObject({ code: "jev_trial_ended" });
    expect(await jevTrialOf(f.db, who, at(8))).toMatchObject({ ended: true });
  });

  test("refused before the address is confirmed, for a callback that isn't one, or cut off by the operator", async () => {
    f = await setup();
    const ask = asking();
    const base = { userId: f.owner.id, email: f.owner.email, state: ask.state, challenge: ask.challenge };
    await expect(grantJevTrial(f.db, { ...base, emailVerified: false, returnUrl: RETURN }, T0)).rejects.toMatchObject({
      code: "email_not_verified",
    });
    await expect(
      grantJevTrial(f.db, { ...base, emailVerified: true, returnUrl: `${ORIGIN}/elsewhere` }, T0),
    ).rejects.toMatchObject({ code: "invalid_return" });
    expect(jevTrialReturnOrigin(`${RETURN}?x=1`)).toBeNull();
    expect(jevTrialReturnOrigin(`ftp://casa.local${JEV_TRIAL_CALLBACK_PATH}`)).toBeNull();
    expect(jevTrialReturnOrigin(RETURN)).toBe(ORIGIN);

    const { redeemed } = await startWeek({ userId: f.owner.id, email: f.owner.email });
    await f.db
      .update(schema.jevRelayTrials)
      .set({ blockedAt: T0 })
      .where(eq(schema.jevRelayTrials.email, f.owner.email.toLowerCase()));
    expect(await authenticateJevTrial(f.db, redeemed.token, at(1))).toBe("blocked");
  });

  test("only Jev's request passes", () => {
    expect(() => jevRelayRequest({ model: "gpt-6", questions: {} })).toThrow();
    expect(() => jevRelayRequest({ model: "jev-latest" })).toThrow();
    expect(() => jevRelayRequest([])).toThrow();
    expect(jevRelayRequest({ model: "jev-1.14", state: "x", questions: { a: {} } }).model).toBe("jev-1.14");
  });
});

describe("the courtesy week on the installation", () => {
  const RELAY = "https://talos.app";

  function relay() {
    const calls: { url: string; auth: string }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization") ?? "" });
      return Response.json({ answers: { ok: { noul: 1 } } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, calls };
  }

  test("calls go to the relay with the week's credentials until it ends, then nothing is called", async () => {
    f = await setup();
    const clock = { now: T0.getTime() };
    const r = relay();
    const keyWrapper = createLocalKeyWrapper(SECRET);
    const key = createJevKey({
      db: f.db,
      keyWrapper,
      keyWrappers: [keyWrapper],
      fetch: r.fetch,
      relayUrl: RELAY,
      now: () => clock.now,
    });
    await key.ready();
    expect(await key.view()).toMatchObject({ source: null, trial: null, trialOffered: true });

    const view = await key.saveTrial(
      { token: "0190a0a0-0000-7000-8000-000000000001.s3cr3t", email: "dono@exemplo.com", endsAt: at(7).toISOString() },
      f.owner.id,
    );
    expect(view).toMatchObject({
      source: "trial",
      via: "relay",
      state: "ok",
      trial: { email: "dono@exemplo.com", endsAt: at(7).toISOString(), ended: false },
      trialOffered: false,
    });
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.trial_started"));
    expect(audit.length).toBeGreaterThan(0);
    // The token is sealed, never kept in the clear.
    const [row] = await f.db.select().from(schema.instanceJevTrial);
    expect(row?.token).not.toContain("s3cr3t");

    await callJev(key, { body: { model: "jev-latest" }, timeoutMs: 2000, fetch: r.fetch });
    expect(r.calls).toEqual([
      {
        url: `${RELAY}/api/jev-relay/v1/systemone`,
        auth: "Bearer 0190a0a0-0000-7000-8000-000000000001.s3cr3t",
      },
    ]);

    clock.now = at(7).getTime();
    expect(key.usable()).toBe(false);
    await expect(
      callJev(key, { body: { model: "jev-latest" }, timeoutMs: 2000, fetch: r.fetch }),
    ).rejects.toMatchObject({
      name: "JevOffError",
    });
    expect(r.calls).toHaveLength(1);
    expect(await key.view()).toMatchObject({ source: null, state: "off", trial: { ended: true }, trialOffered: false });
  });

  test("a key of its own wins over the week, and a week for another relay is none", async () => {
    f = await setup();
    const keyWrapper = createLocalKeyWrapper(SECRET);
    const make = (relayUrl: string | null) =>
      createJevKey({
        db: f.db,
        keyWrapper,
        keyWrappers: [keyWrapper],
        fetch: relay().fetch,
        relayUrl,
        now: () => T0.getTime(),
      });
    const key = make(RELAY);
    await key.ready();
    await key.saveTrial(
      { token: "0190a0a0-0000-7000-8000-000000000001.s3cr3t", email: "dono@exemplo.com", endsAt: at(7).toISOString() },
      f.owner.id,
    );
    await key.save("ts_live_own_key_1234", f.owner.id);
    expect(await key.view()).toMatchObject({ source: "settings", via: "typesafe", trial: { ended: false } });
    expect(await key.key()).toBe("ts_live_own_key_1234");

    const elsewhere = make("https://outro.exemplo");
    await elsewhere.ready();
    await elsewhere.remove(f.owner.id);
    expect(await elsewhere.key()).toBeNull();
    const off = make(null);
    await off.ready();
    expect(await off.view()).toMatchObject({ trialOffered: false });
  });
});
