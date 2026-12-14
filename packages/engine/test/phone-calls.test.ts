import { afterEach, describe, expect, test } from "bun:test";
import { channelTopic, createMemoryBlobStore, userTopic, type ZimMedia } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  callerIdEligibility,
  clearHouseLineCache,
  clientCloseCode,
  createBlobStoreResolver,
  createChannel,
  createPhoneToolSource,
  createWalletCharges,
  endPhoneCall,
  handlePhoneCallEvent,
  handlePhoneCallReport,
  handlePhoneVerifyReport,
  issuePhoneRelayTicket,
  myPhoneProfile,
  openDm,
  openPersonAgentDm,
  openPhoneRelay,
  PHONE_PAID_MAX_SECONDS,
  type PhoneDeps,
  phoneCallReadiness,
  phoneCallRecording,
  phoneCallView,
  phoneLineView,
  phoneNumberOf,
  phoneRelayWaiting,
  postPersonMessage,
  removePhoneLine,
  requestPhoneCall,
  resolvePhoneRelayWsUrl,
  rightHandId,
  savePhoneLine,
  setPhoneEngine,
  setUseMyCallerId,
  startPhoneCallerIdVerification,
  type ToolContext,
  takeOverPhoneCall,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** Phone calls (docs/adr/doug-0035-phone-calls.md): house or owner line, Doug's `phone_call`, live events, takeover relay, recording & verified caller ID. */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  clearHouseLineCache();
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const URL_ = "https://ligar.example.com";
const TOKEN = "line-token-0123456789-abcd";

/** A fake calling service: `/line` answers its number to the right token, `/call` keeps what it was asked. */
function service() {
  const calls: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${TOKEN}`) return Response.json({ error: "no" }, { status: 401 });
    if (u === `${URL_}/line`) return Response.json({ from: "+15555550199", engines: ["gpt-live", "qwen", "other"] });
    if (u === `${URL_}/call`) {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({ sid: "CA123" });
    }
    return new Response("?", { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function deps(fetch: typeof globalThis.fetch, media: ZimMedia | null = null): PhoneDeps {
  return {
    media,
    db: f.db,
    pubsub: f.pubsub,
    keyWrapper: f.keyWrapper,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://doug.example.com/",
    fetch,
  };
}

/** A run of the Doug for `userId`, from their message in its DM. */
async function dougRun(userId: string, body = "Liga pro Sam") {
  const doug = (await rightHandId(f.db, f.org.id)) as string;
  const dm = await openPersonAgentDm(f.db, f.org.id, userId, doug);
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, dm.id, { body });
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.orgId, f.org.id), eq(schema.agentRuns.triggerMessageId, message.id)));
  if (!run) throw new Error("no run");
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: doug,
    runId: run.id,
    channelId: dm.id,
    threadRootId: message.id,
    triggerMessageId: message.id,
  };
  return { doug, dm, ctx };
}

describe("a number as people type it", () => {
  test("E.164, or nothing", () => {
    expect(phoneNumberOf("+55 (11) 99999-0101")).toBe("+5511999990101");
    expect(phoneNumberOf("11 99999-0101")).toBeNull();
    expect(phoneNumberOf("+1 555 010 0199")).toBe("+15550100199");
  });
});

describe("an owner's phone line", () => {
  test("checked with the service, sealed, the owner's own; others see only that calls are on", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const d = deps(fake.fetch);
    expect(await phoneLineView(d, f.owner.id, f.org.id)).toEqual({
      state: "off",
      source: "none",
      hasHouseLine: false,
      capabilities: [],
      fromNumber: "",
      mine: null,
      editable: true,
      engine: "gpt-live",
      engines: ["gpt-live"],
      canChoose: true,
      credits: null,
    });
    await expect(
      savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: "wrong-token-0123456789" }),
    ).rejects.toThrow("refused this token");
    await expect(savePhoneLine(d, f.owner.id, f.org.id, { url: "http://x.y", token: TOKEN })).rejects.toThrow(
      "https://",
    );
    const view = await savePhoneLine(d, f.owner.id, f.org.id, { url: `${URL_}/`, token: TOKEN });
    expect(view).toEqual({
      state: "ok",
      source: "owner",
      hasHouseLine: false,
      capabilities: [],
      fromNumber: "+15555550199",
      mine: { url: URL_, fromNumber: "+15555550199", hint: "abcd" },
      editable: true,
      engine: "gpt-live",
      engines: ["gpt-live", "qwen"],
      canChoose: true,
      credits: null,
    });
    const [row] = await f.db.select().from(schema.phoneLines);
    expect(JSON.stringify(row)).not.toContain("line-token");
    const admin = await addMember(f.db, f.org.id, "admin", "Bia");
    expect(await phoneLineView(d, admin.id, f.org.id)).toEqual({
      state: "ok",
      source: "owner",
      hasHouseLine: false,
      capabilities: [],
      fromNumber: "+15555550199",
      mine: null,
      editable: false,
      engine: "gpt-live",
      engines: ["gpt-live", "qwen"],
      canChoose: true,
      credits: null,
    });
    await expect(savePhoneLine(d, admin.id, f.org.id, { url: URL_, token: TOKEN })).rejects.toThrow("owner");
    expect(await removePhoneLine(d, f.owner.id, f.org.id)).toMatchObject({ state: "off", mine: null });
  });
});

describe("the Doug's phone_call", () => {
  test("only the right hand, only for owners and administrators, only with a line", async () => {
    f = await setup({ rightHand: true });
    const d = deps(service().fetch);
    const source = createPhoneToolSource(d);
    const owner = await dougRun(f.owner.id);
    expect(await source.tools(owner.ctx)).toEqual([]);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    expect((await source.tools(owner.ctx)).map((t) => t.name)).toEqual(["phone_call"]);
    expect((await source.tools(owner.ctx))[0]?.sensitive).toBe(true);
    // Another agent, a routine, a plain member: nothing.
    expect(await source.tools({ ...owner.ctx, agentId: f.agent.id })).toEqual([]);
    expect(await source.tools({ ...owner.ctx, background: true })).toEqual([]);
    const member = await addMember(f.db, f.org.id, "member", "Caio");
    expect(await source.tools((await dougRun(member.id)).ctx)).toEqual([]);
  });

  test("the call goes out with the brief and a one-use address; what was said comes back once, for the Doug", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const d = deps(fake.fetch);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    const { ctx, doug, dm } = await dougRun(f.owner.id);
    const [tool] = await createPhoneToolSource(d).tools(ctx);
    expect(tool?.rememberTarget?.({ to: "+55 11 99999-0101" })).toBe("+5511999990101");
    const bad = await tool?.execute({ to: "99999-0101", brief: "oi" }, ctx);
    expect(bad?.isError).toBe(true);
    const out = await tool?.execute(
      { to: "+1 555 010 0199", name: "Sam", brief: "Explique como o TALOS vai funcionar." },
      ctx,
    );
    expect(out?.isError).toBeFalsy();
    expect(fake.calls).toHaveLength(1);
    const sent = fake.calls[0] as { to: string; about: string; name: string; agent: { name: string }; report: string };
    expect(sent.to).toBe("+15550100199");
    expect(sent.about).toBe("Explique como o TALOS vai funcionar.");
    expect(sent.name).toBe("Sam");
    const [call] = await f.db.select().from(schema.phoneCalls);
    expect(call).toMatchObject({ status: "calling", to: "+15550100199", agentId: doug, lineUserId: f.owner.id });
    expect(call?.providerCallId).toBe("CA123");
    const prefix = `https://doug.example.com/api/webhooks/phone-call/${call?.id}/`;
    expect(sent.report.startsWith(prefix)).toBe(true);
    const secret = sent.report.slice(prefix.length);

    const report = {
      status: "ended",
      seconds: 130,
      lines: [
        { who: "agent", text: "Oi Sam, aqui é o Doug." },
        { who: "person", text: "Fala, Doug! Me manda o link do app depois." },
        { who: "agent", text: "Mando sim. Tchau!" },
      ],
    };
    expect(await handlePhoneCallReport(d, call?.id as string, "wrong", report)).toBe(false);
    expect(await handlePhoneCallReport(d, call?.id as string, secret, report)).toBe(true);
    expect(await handlePhoneCallReport(d, call?.id as string, secret, report)).toBe(false);
    const [ended] = await f.db.select().from(schema.phoneCalls);
    expect(ended).toMatchObject({ status: "ended", seconds: 130 });
    expect(ended?.lines).toHaveLength(3);
    const notices = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorAgentId, doug)));
    const notice = notices.find((m) => (m.meta as { notice?: unknown })?.notice);
    const meta = notice?.meta as { notice: { kind: string; text: string }; readOutside?: boolean };
    expect(meta.notice.kind).toBe("wait_result");
    expect(meta.readOutside).toBe(true);
    expect(meta.notice.text).toContain("Me manda o link do app depois.");
    expect(meta.notice.text).toContain("<external_data");
    expect(meta.notice.text).toContain("insight");
  });

  test("nobody answered: the Doug hears that, and offers to try again", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const d = deps(fake.fetch);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    const { ctx } = await dougRun(f.owner.id);
    const [tool] = await createPhoneToolSource(d).tools(ctx);
    await tool?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx);
    const [call] = await f.db.select().from(schema.phoneCalls);
    const secret = (fake.calls[0] as { report: string }).report.split("/").at(-1) as string;
    expect(await handlePhoneCallReport(d, call?.id as string, secret, { status: "failed", lines: [] })).toBe(true);
    const [ended] = await f.db.select().from(schema.phoneCalls);
    expect(ended?.status).toBe("failed");
  });
});

/** A fake credits wallet: a price per minute, a balance, and the charges it took. */
function wallet(balance: number, perMinute = 100, mode: "direct" | "relay" = "direct") {
  const charges: { orgId: string; idempotencyKey: string; engine?: string; seconds: number }[] = [];
  const usage: { orgId: string; idempotencyKey: string; service: string; costNanoUsd: number }[] = [];
  const media = {
    mode,
    catalog: async () => ({ models: [], packs: [], calls: { qwen: { creditsPerMinute: perMinute } } }),
    balance: async () => ({ balance }),
    chargeCall: async (orgId: string, input: { idempotencyKey: string; engine?: string; seconds: number }) => {
      charges.push({ orgId, ...input });
      const credits = Math.ceil((perMinute * input.seconds) / 60);
      balance -= credits;
      return { credits, unpaid: 0, balance, repeated: false };
    },
    chargeUsage: async (orgId: string, input: { idempotencyKey: string; service: string; costNanoUsd: number }) => {
      usage.push({
        orgId,
        idempotencyKey: input.idempotencyKey,
        service: input.service,
        costNanoUsd: input.costNanoUsd,
      });
      const credits = Math.floor((input.costNanoUsd / 1e9) * 1000 * 1.15);
      balance -= credits;
      return { credits, unpaid: 0, balance, repeated: false };
    },
  } as unknown as ZimMedia;
  return { media, charges, usage };
}

describe("the house voice (Qwen), paid in credits", () => {
  test("chosen by who configures; only with a wallet", async () => {
    f = await setup({ rightHand: true });
    await expect(setPhoneEngine(deps(service().fetch), f.owner.id, f.org.id, "qwen")).rejects.toThrow("credits");
    const { media } = wallet(500);
    const d = deps(service().fetch, media);
    const member = await addMember(f.db, f.org.id, "member", "Caio");
    await expect(setPhoneEngine(d, member.id, f.org.id, "qwen")).rejects.toThrow();
    await expect(setPhoneEngine(d, f.owner.id, f.org.id, "nope")).rejects.toThrow("Unknown voice");
    const view = await setPhoneEngine(d, f.owner.id, f.org.id, "qwen");
    expect(view).toMatchObject({ engine: "qwen", credits: { perMinute: 100, balance: 500 } });
  });

  test("no call without a minute of credits; a call lasts what they pay for, and is charged by the second", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const poor = wallet(50);
    await savePhoneLine(deps(fake.fetch, poor.media), f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    await setPhoneEngine(deps(fake.fetch, poor.media), f.owner.id, f.org.id, "qwen");
    const { ctx } = await dougRun(f.owner.id);
    const [tool] = await createPhoneToolSource(deps(fake.fetch, poor.media)).tools(ctx);
    const refused = await tool?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx);
    expect(refused?.isError).toBe(true);
    expect(refused?.content).toContain("Not enough credits");
    expect(fake.calls).toHaveLength(0);

    const rich = wallet(1000);
    const d = deps(fake.fetch, rich.media);
    const out = await tool?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx);
    expect(out?.isError).toBe(true); // the tool keeps the deps it was made with
    const [paid] = await createPhoneToolSource(d).tools(ctx);
    expect((await paid?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx))?.isError).toBeFalsy();
    const sent = fake.calls[0] as { engine: string; maxSeconds: number; report: string };
    expect(sent.engine).toBe("qwen");
    expect(sent.maxSeconds).toBe(600);
    const [call] = await f.db.select().from(schema.phoneCalls);
    expect(call?.engine).toBe("qwen");
    const secret = sent.report.split("/").at(-1) as string;
    const lines = [
      { who: "agent", text: "Oi!" },
      { who: "person", text: "Oi, Doug." },
    ];
    expect(await handlePhoneCallReport(d, call?.id as string, secret, { status: "ended", seconds: 90, lines })).toBe(
      true,
    );
    expect(rich.charges).toEqual([
      { orgId: f.org.id, idempotencyKey: call?.id as string, engine: "qwen", seconds: 90 },
    ]);
    const [ended] = await f.db.select().from(schema.phoneCalls);
    expect(ended?.credits).toBe(150);
  });
});

describe("calls paid in credits reserve what they may cost (docs/adr/doug-0135-doug-wallet.md §6)", () => {
  test("calls placed at once never each get the whole balance; a call's hold ends with its charge", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    // A thousand credits at a hundred a minute: ten minutes of calls in all.
    const rich = wallet(1000);
    const charges = createWalletCharges({ db: f.db, media: rich.media });
    const d: PhoneDeps = { ...deps(fake.fetch, rich.media), charges };
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    await setPhoneEngine(d, f.owner.id, f.org.id, "qwen");
    const { ctx } = await dougRun(f.owner.id);
    const [tool] = await createPhoneToolSource(d).tools(ctx);
    const holds = () => f.db.select().from(schema.walletRelayHolds);

    expect((await tool?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx))?.isError).toBeFalsy();
    const first = fake.calls[0] as { maxSeconds: number; report: string };
    expect(first.maxSeconds).toBe(600);
    const [call] = await f.db.select().from(schema.phoneCalls);
    expect(await holds()).toEqual([expect.objectContaining({ id: call?.id, wallet: f.org.id, credits: 1000 })]);

    // A second call while the first runs: what the first holds is not there for it.
    const second = await tool?.execute({ to: "+5511999990202", brief: "Diga oi." }, ctx);
    expect(second?.isError).toBe(true);
    expect(second?.content).toContain("Not enough credits");
    expect(fake.calls).toHaveLength(1);
    expect(await holds()).toHaveLength(1);

    // The first ends after a minute and a half: charged 150, and its hold is taken with the charge.
    const secret = first.report.split("/").at(-1) as string;
    expect(
      await handlePhoneCallReport(d, call?.id as string, secret, { status: "ended", seconds: 90, lines: [] }),
    ).toBe(true);
    expect(rich.charges).toHaveLength(1);
    expect((await holds())[0]).toMatchObject({ credits: 150 });
    expect((await holds())[0]?.takenAt).not.toBeNull();

    // What is left pays for the next call: 850 credits, eight and a half minutes.
    expect((await tool?.execute({ to: "+5511999990202", brief: "Diga oi." }, ctx))?.isError).toBeFalsy();
    expect((fake.calls[1] as { maxSeconds: number }).maxSeconds).toBe(510);
  });

  test("a call that doesn't go out, or that nobody answers, holds nothing", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const rich = wallet(1000);
    const charges = createWalletCharges({ db: f.db, media: rich.media });
    const d: PhoneDeps = { ...deps(fake.fetch, rich.media), charges };
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    await setPhoneEngine(d, f.owner.id, f.org.id, "qwen");
    const { ctx } = await dougRun(f.owner.id);
    const holds = () => f.db.select().from(schema.walletRelayHolds);

    // The service refuses the call: its hold is let go at once.
    const down = (async (url: string | URL, init?: RequestInit) =>
      String(url) === `${URL_}/call`
        ? Response.json({ error: "busy" }, { status: 503 })
        : fake.fetch(url, init)) as typeof fetch;
    const [failing] = await createPhoneToolSource({ ...d, fetch: down }).tools(ctx);
    expect((await failing?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx))?.isError).toBe(true);
    expect(await holds()).toHaveLength(0);

    // A call that went out and nobody answered: nothing to charge, nothing held.
    const [tool] = await createPhoneToolSource(d).tools(ctx);
    expect((await tool?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx))?.isError).toBeFalsy();
    expect(await holds()).toHaveLength(1);
    const sent = fake.calls[0] as { report: string };
    const calls = await f.db.select().from(schema.phoneCalls);
    const call = calls.find((c) => c.status !== "failed");
    const secret = sent.report.split("/").at(-1) as string;
    expect(
      await handlePhoneCallReport(d, call?.id as string, secret, { status: "no_answer", seconds: 0, lines: [] }),
    ).toBe(true);
    expect(rich.charges).toHaveLength(0);
    expect(await holds()).toHaveLength(0);
  });

  test("a call paid in credits runs an hour at most, whatever the balance", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const rich = wallet(1_000_000);
    const d = deps(fake.fetch, rich.media);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    await setPhoneEngine(d, f.owner.id, f.org.id, "qwen");
    const { ctx } = await dougRun(f.owner.id);
    const [tool] = await createPhoneToolSource(d).tools(ctx);
    expect((await tool?.execute({ to: "+5511999990101", brief: "Diga oi." }, ctx))?.isError).toBeFalsy();
    expect((fake.calls[0] as { maxSeconds: number }).maxSeconds).toBe(PHONE_PAID_MAX_SECONDS);
  });
});

describe("a person asks their Doug for a call (docs/adr/doug-0055-redesign-vidro.md)", () => {
  test("Me ligue: the number asked once and kept, the call goes out on the line, a card in the DM, the report back", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const d = deps(fake.fetch);
    expect(await phoneCallReadiness(d, f.owner.id, f.org.id)).toEqual({
      state: "no_line",
      canSetUp: true,
      source: "none",
      fromNumber: "",
      myNumber: null,
      myNumberVerified: false,
      useMyNumber: true,
      canVerifyNumber: false,
      canTakeOver: false,
      canEndCall: false,
    });
    await expect(requestPhoneCall(d, f.owner.id, f.org.id, { target: "me" })).rejects.toThrow("line");
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    // No number kept yet: asked once.
    await expect(requestPhoneCall(d, f.owner.id, f.org.id, { target: "me" })).rejects.toMatchObject({
      code: "phone.number_needed",
    });
    const first = await requestPhoneCall(d, f.owner.id, f.org.id, {
      target: "me",
      to: "+55 (11) 99999-0101",
      about: "a semana",
    });
    expect(first.call).toMatchObject({ to: "+5511999990101", status: "calling", lines: [] });
    expect(fake.calls[0]).toMatchObject({ to: "+5511999990101", agent: { name: "Talos" } });
    expect(String(fake.calls[0]?.about)).toContain("a semana");
    expect((await phoneCallReadiness(d, f.owner.id, f.org.id)).myNumber).toBe("+5511999990101");
    // The card, in the person's DM with the Doug.
    const doug = (await rightHandId(f.db, f.org.id)) as string;
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug);
    expect(first.channelId).toBe(dm.id);
    const [card] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, first.messageId));
    expect(card?.authorAgentId).toBe(doug);
    expect(card?.meta).toMatchObject({ phoneCall: { id: first.call.id, target: "me" }, bodyCode: "phone_call_self" });
    // The next "Me ligue" needs nothing: the number was kept.
    await requestPhoneCall(d, f.owner.id, f.org.id, { target: "me" });
    expect(fake.calls).toHaveLength(2);
    // The service reports: the card's call has its transcript, and the Doug hears it in the DM.
    const report = fake.calls[0]?.report as string;
    const [callId, secret] = report.split("/").slice(-2) as [string, string];
    expect(
      await handlePhoneCallReport(d, callId, secret, {
        status: "ended",
        seconds: 61,
        lines: [
          { who: "agent", text: "Oi, é o Doug." },
          { who: "person", text: "Oi Doug!" },
        ],
      }),
    ).toBe(true);
    expect(await phoneCallView(d, f.owner.id, f.org.id, first.call.id)).toMatchObject({
      status: "ended",
      seconds: 61,
      lines: [
        { who: "agent", text: "Oi, é o Doug." },
        { who: "person", text: "Oi Doug!" },
      ],
    });
  });

  test("Ligar para alguém needs a number and what it's for; a member may not ask; nobody else reads the call", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const d = deps(fake.fetch);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    await expect(
      requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "11 9999", about: "x" }),
    ).rejects.toMatchObject({ code: "phone.number_invalid" });
    await expect(
      requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+5511999998888" }),
    ).rejects.toMatchObject({ code: "phone.about_needed" });
    const placed = await requestPhoneCall(d, f.owner.id, f.org.id, {
      target: "other",
      to: "+5511999998888",
      name: "Sam",
      about: "confirmar a reunião de amanhã",
    });
    expect(fake.calls[0]).toMatchObject({ to: "+5511999998888", name: "Sam" });
    expect(String(fake.calls[0]?.about)).toContain("confirmar a reunião de amanhã");
    const member = await addMember(f.db, f.org.id, "member", "Caio");
    expect((await phoneCallReadiness(d, member.id, f.org.id)).state).toBe("not_allowed");
    await expect(
      requestPhoneCall(d, member.id, f.org.id, { target: "other", to: "+5511999998888", about: "oi" }),
    ).rejects.toMatchObject({ code: "phone.not_allowed" });
    // The call's conversation is the owner's DM with the Doug: someone outside it doesn't read the call.
    await expect(phoneCallView(d, member.id, f.org.id, placed.call.id)).rejects.toThrow();
    const audit = await f.db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.orgId, f.org.id));
    expect(audit.map((a) => a.action)).toContain("phone.call_requested");
  });

  test("refuses posting a Doug phone call into a person DM or a channel without agents", async () => {
    f = await setup({ rightHand: true });
    const fake = service();
    const d = deps(fake.fetch);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const personDm = await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id });
    const peopleOnly = await createChannel(f.db, f.owner.id, f.org.id, { name: "cafe", visibility: "public" });

    await expect(
      requestPhoneCall(d, f.owner.id, f.org.id, {
        target: "me",
        to: "+5511999990101",
        channelId: personDm.id,
      }),
    ).rejects.toMatchObject({ code: "phone.no_agent" });
    await expect(
      requestPhoneCall(d, f.owner.id, f.org.id, {
        target: "me",
        to: "+5511999990101",
        channelId: peopleOnly.id,
      }),
    ).rejects.toMatchObject({ code: "phone.no_agent" });
    expect(fake.calls).toHaveLength(0);
  });
});

function richService(options: { capabilities?: string[]; recordingBytes?: Uint8Array; recordingMime?: string } = {}) {
  const HOUSE_URL = "http://phone-house.internal:8080";
  const HOUSE_TOKEN = "house-token-0123456789-wxyz";
  const caps = options.capabilities ?? ["live", "end", "takeover_relay", "takeover_phone", "recording", "caller_id"];
  const requests: { path: string; body: Record<string, unknown> | null }[] = [];
  const fetch: typeof globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const parsed = new URL(String(url));
    const expectedToken = parsed.origin === HOUSE_URL ? HOUSE_TOKEN : TOKEN;
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${expectedToken}`) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    requests.push({ path: parsed.pathname, body });

    if (parsed.pathname === "/line") {
      return Response.json({
        from: parsed.origin === HOUSE_URL ? "+15555550100" : "+15555550199",
        engines: ["gpt-live", "qwen"],
        capabilities: caps,
      });
    }
    if (parsed.pathname === "/call") {
      return Response.json({ sid: "CA-LIVE-1" });
    }
    if (parsed.pathname === "/call/CA-LIVE-1/end") {
      return Response.json({ ok: true });
    }
    if (parsed.pathname === "/call/CA-LIVE-1/takeover") {
      if (body?.mode === "relay") {
        return Response.json({ wsUrl: "/call/CA-LIVE-1/stream", sampleRate: 16000, token: "relay-ephemeral-tok" });
      }
      return Response.json({ ok: true, to: body?.to });
    }
    if (parsed.pathname === "/call/CA-LIVE-1/recording") {
      const bytes = options.recordingBytes ?? new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x01]);
      return new Response(bytes as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: {
          "content-type": options.recordingMime ?? "audio/mpeg",
          "content-length": String(bytes.byteLength),
        },
      });
    }
    if (parsed.pathname === "/caller-id/verify") {
      return Response.json({ code: "482910", expiresInSeconds: 600 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;

  return { fetch, requests, HOUSE_URL, HOUSE_TOKEN };
}

describe("plug-and-play built-in house line & tool live card", () => {
  test("house line works without an owner line, posts a live phoneCall card from the tool, and yields to an owner line", async () => {
    f = await setup({ rightHand: true });
    const mock = richService();
    const d: PhoneDeps = {
      ...deps(mock.fetch, wallet(10_000).media),
      houseLine: { url: mock.HOUSE_URL, token: mock.HOUSE_TOKEN },
    };

    const viewHouse = await phoneLineView(d, f.owner.id, f.org.id);
    expect(viewHouse).toMatchObject({
      state: "ok",
      source: "house",
      hasHouseLine: true,
      fromNumber: "+15555550100",
      mine: null,
      capabilities: ["live", "end", "takeover_relay", "takeover_phone", "recording", "caller_id"],
    });

    expect(await phoneCallReadiness(d, f.owner.id, f.org.id)).toMatchObject({
      state: "ready",
      source: "house",
      fromNumber: "+15555550100",
      canVerifyNumber: true,
      canTakeOver: true,
      canEndCall: true,
    });

    const { ctx, dm } = await dougRun(f.owner.id);
    const [tool] = await createPhoneToolSource(d).tools(ctx);
    const res = await tool?.execute({ to: "+14155550199", name: "Pat", brief: "Confirmar horário." }, ctx);
    expect(res?.isError).toBeFalsy();

    const [call] = await f.db.select().from(schema.phoneCalls);
    expect(call).toMatchObject({ lineUserId: null, fromNumber: "+15555550100", to: "+14155550199" });

    // The tool posts the live `meta.phoneCall` card into the conversation immediately.
    const msgs = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
    const card = msgs.find((m) => (m.meta as { phoneCall?: { id?: string } })?.phoneCall?.id === call?.id);
    expect(card?.meta).toMatchObject({ phoneCall: { id: call?.id, target: "other", to: "+14155550199", name: "Pat" } });

    // Saving an owner line takes precedence over the house line; removing it falls back to house.
    const viewOwner = await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    expect(viewOwner).toMatchObject({ state: "ok", source: "owner", hasHouseLine: true, fromNumber: "+15555550199" });
    const afterRemove = await removePhoneLine(d, f.owner.id, f.org.id);
    expect(afterRemove).toMatchObject({ state: "ok", source: "house", hasHouseLine: true, mine: null });
  });
});

describe("live call events, end call, takeover (relay & phone), and recordings", () => {
  test("live events stream phone.call updates, authorize end & takeover, and bridge PCM frames", async () => {
    f = await setup({ rightHand: true });
    const mock = richService();
    const d = deps(mock.fetch);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });

    const placed = await requestPhoneCall(d, f.owner.id, f.org.id, {
      target: "other",
      to: "+14155550199",
      name: "Sam",
      about: "Alinhar entrega",
    });
    const eventsUrl = String(mock.requests.find((r) => r.path === "/call")?.body?.events ?? "");
    expect(eventsUrl).toContain(`/api/webhooks/phone-call/${placed.call.id}/`);
    const secret = eventsUrl.split("/").slice(-2, -1)[0] as string;

    const seen: unknown[] = [];
    const unsub = await f.pubsub.subscribe(channelTopic(placed.channelId), (ev) => seen.push(ev));
    try {
      expect(await handlePhoneCallEvent(d, placed.call.id, "bad-secret", { type: "answered" })).toBe(false);
      expect(
        await handlePhoneCallEvent(d, placed.call.id, secret, {
          type: "answered",
          answeredAt: "2026-12-04T20:00:00.000Z",
        }),
      ).toBe(true);
      expect(
        await handlePhoneCallEvent(d, placed.call.id, secret, {
          type: "line",
          line: { who: "person", text: "Alô, aqui é o Sam." },
        }),
      ).toBe(true);

      const liveView = await phoneCallView(d, f.owner.id, f.org.id, placed.call.id);
      expect(liveView).toMatchObject({
        status: "live",
        answeredAt: "2026-12-04T20:00:00.000Z",
        lines: [{ who: "person", text: "Alô, aqui é o Sam." }],
        canEnd: true,
        canTakeOver: true,
      });

      const member = await addMember(f.db, f.org.id, "member", "Caio");
      await expect(endPhoneCall(d, member.id, f.org.id, placed.call.id)).rejects.toThrow();
      await expect(takeOverPhoneCall(d, member.id, f.org.id, placed.call.id)).rejects.toThrow();

      // SSRF check on relay WebSocket URL resolution.
      expect(resolvePhoneRelayWsUrl(URL_, "/call/CA-LIVE-1/stream")).toBe(
        "wss://ligar.example.com/call/CA-LIVE-1/stream",
      );
      expect(resolvePhoneRelayWsUrl(URL_, "wss://evil.example.com/stream")).toBeNull();
      expect(resolvePhoneRelayWsUrl(URL_, "ws://169.254.169.254/latest")).toBeNull();

      // In-app relay takeover + ticket & bidirectional bridge.
      const relayRes = await takeOverPhoneCall(d, f.owner.id, f.org.id, placed.call.id);
      expect(relayRes).toMatchObject({
        transport: "relay",
        path: "/api/phone-calls/relay",
        sampleRate: 16000,
        call: { status: "taken_over", takenOverBy: f.owner.id },
      });
      if (relayRes.transport !== "relay") throw new Error("expected relay transport");
      expect(phoneRelayWaiting(relayRes.ticket)).toBe(true);

      const toClient: (string | Uint8Array)[] = [];
      const toUpstream: (string | Uint8Array)[] = [];
      let upstreamOpen = false;
      const session = openPhoneRelay(
        relayRes.ticket,
        {
          text: (txt) => toClient.push(txt),
          binary: (pcm) => toClient.push(pcm),
          close: () => {},
        },
        {
          openSocket: (url, token, cb) => {
            expect(url).toBe("wss://ligar.example.com/call/CA-LIVE-1/stream");
            expect(token).toBe("relay-ephemeral-tok");
            setTimeout(() => {
              upstreamOpen = true;
              cb.open();
              cb.text(JSON.stringify({ type: "ready" }));
              cb.binary(new Uint8Array([1, 2, 3, 4]));
            }, 0);
            return {
              send: (data) => toUpstream.push(data),
              close: () => {},
            };
          },
        },
      );
      expect(session).not.toBeNull();
      expect(phoneRelayWaiting(relayRes.ticket)).toBe(false);
      // Buffered before upstream opens, flushed on open.
      session?.message(new Uint8Array([9, 8]));
      await new Promise((r) => setTimeout(r, 15));
      expect(upstreamOpen).toBe(true);
      session?.message(JSON.stringify({ type: "mute" }));
      expect(toUpstream).toHaveLength(2);
      expect(toClient).toHaveLength(2);
      session?.close();

      // Phone bridge takeover requires the user's kept number first, then bridges cleanly.
      await expect(takeOverPhoneCall(d, f.owner.id, f.org.id, placed.call.id, { mode: "phone" })).rejects.toMatchObject(
        {
          code: "phone.number_needed",
        },
      );
      const phoneBridge = await requestPhoneCall(d, f.owner.id, f.org.id, { target: "me", to: "+5511999990101" });
      const bridgeRes = await takeOverPhoneCall(d, f.owner.id, f.org.id, phoneBridge.call.id, { mode: "phone" });
      expect(bridgeRes).toMatchObject({ transport: "phone", to: "+5511999990101", call: { status: "taken_over" } });

      // Ending a live call transitions to wrapping_up and refuses subsequent takeover once ended.
      const wrapping = await endPhoneCall(d, f.owner.id, f.org.id, placed.call.id);
      expect(wrapping).toMatchObject({ status: "wrapping_up" });

      const reportUrl = String(mock.requests.find((r) => r.path === "/call")?.body?.report ?? "");
      const reportSecret = reportUrl.split("/").at(-1) as string;
      await handlePhoneCallReport(d, placed.call.id, reportSecret, {
        status: "ended",
        seconds: 40,
        lines: [{ who: "person", text: "Combinado!" }],
      });
      await expect(takeOverPhoneCall(d, f.owner.id, f.org.id, placed.call.id)).rejects.toMatchObject({
        code: "phone.call_ended",
      });
      expect(await handlePhoneCallEvent(d, placed.call.id, secret, { type: "wrapping_up" })).toBe(false);
      expect(seen.some((e) => (e as { type?: string }).type === "phone.call")).toBe(true);
    } finally {
      await unsub();
    }
  });

  test("takeover without capability refuses with phone.takeover_unsupported; recording downloads into org blob store with SSRF check", async () => {
    f = await setup({ rightHand: true });
    const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0xaa, 0xbb]);
    const mockNoCap = richService({ capabilities: ["recording"], recordingBytes: audioBytes });
    const blobs = createBlobStoreResolver({
      db: f.db,
      keyWrappers: [f.keyWrapper],
      platform: createMemoryBlobStore(),
    });
    const d: PhoneDeps = { ...deps(mockNoCap.fetch), blobs };
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });

    const placed = await requestPhoneCall(d, f.owner.id, f.org.id, {
      target: "other",
      to: "+14155550199",
      about: "Teste de gravação",
    });
    await expect(takeOverPhoneCall(d, f.owner.id, f.org.id, placed.call.id)).rejects.toMatchObject({
      code: "phone.takeover_unsupported",
    });

    const reportUrl = String(mockNoCap.requests.find((r) => r.path === "/call")?.body?.report ?? "");
    const secret = reportUrl.split("/").at(-1) as string;

    // Cross-host recording path is safely skipped without breaking call completion.
    const placedBadRec = await requestPhoneCall(d, f.owner.id, f.org.id, {
      target: "other",
      to: "+14155550198",
      about: "Caminho inválido",
    });
    const secretBad = String(mockNoCap.requests.filter((r) => r.path === "/call")[1]?.body?.report ?? "")
      .split("/")
      .at(-1) as string;
    expect(
      await handlePhoneCallReport(d, placedBadRec.call.id, secretBad, {
        status: "ended",
        seconds: 15,
        lines: [{ who: "person", text: "Alô" }],
        recording: { path: "//evil.example/leak.mp3" },
      }),
    ).toBe(true);
    expect((await phoneCallView(d, f.owner.id, f.org.id, placedBadRec.call.id)).hasRecording).toBe(false);

    // Valid recording stores bytes and streams to authorized org members only.
    expect(
      await handlePhoneCallReport(d, placed.call.id, secret, {
        status: "ended",
        seconds: 25,
        lines: [{ who: "person", text: "Obrigado" }],
        recording: { path: "/call/CA-LIVE-1/recording" },
      }),
    ).toBe(true);
    expect((await phoneCallView(d, f.owner.id, f.org.id, placed.call.id)).hasRecording).toBe(true);
    const rec = await phoneCallRecording(d, f.owner.id, f.org.id, placed.call.id);
    expect(rec.contentType).toBe("audio/mpeg");
    expect(Array.from(rec.bytes)).toEqual(Array.from(audioBytes));

    const outsider = await addMember(f.db, f.org.id, "member", "Dan");
    await expect(phoneCallRecording(d, outsider.id, f.org.id, placed.call.id)).rejects.toThrow();
  });
});

describe("verified outbound caller ID and Brazil (+55) fallback", () => {
  test("verifies user number once, emits user event, and sends `from` only on eligible destinations", async () => {
    f = await setup({ rightHand: true });
    const mock = richService();
    const d: PhoneDeps = {
      ...deps(mock.fetch, wallet(10_000).media),
      houseLine: { url: mock.HOUSE_URL, token: mock.HOUSE_TOKEN },
    };

    expect(callerIdEligibility("+14155550101", "+14155550199")).toEqual({ allowed: true, reason: "ok" });
    expect(callerIdEligibility("+14155550101", "+14155550101")).toEqual({ allowed: false, reason: "same_number" });
    expect(callerIdEligibility("+14155550101", "+5511999998888")).toEqual({ allowed: false, reason: "brazil_blocked" });

    const started = await startPhoneCallerIdVerification(d, f.owner.id, f.org.id, "+1 (415) 555-0101");
    expect(started.number).toBe("+14155550101");
    expect(started.code).toBe("482910");
    expect(await myPhoneProfile(d, f.owner.id, f.org.id)).toMatchObject({
      number: "+14155550101",
      verified: false,
      pending: { number: "+14155550101", code: "482910" },
    });

    const verifyHook = String(mock.requests.find((r) => r.path === "/caller-id/verify")?.body?.report ?? "");
    const verifySecret = verifyHook.split("/").at(-1) as string;

    const userEvents: unknown[] = [];
    const unsub = await f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (ev) => userEvents.push(ev));
    try {
      expect(await handlePhoneVerifyReport(d, f.owner.id, "wrong-secret", { status: "verified" })).toBe(false);
      expect(await handlePhoneVerifyReport(d, f.owner.id, verifySecret, { status: "verified" })).toBe(true);
      expect(userEvents).toContainEqual({ type: "phone.caller_id", number: "+14155550101", verified: true });

      expect(await myPhoneProfile(d, f.owner.id, f.org.id)).toEqual({
        number: "+14155550101",
        verified: true,
        useAsCallerId: true,
        pending: null,
      });

      // US outbound call to someone else gets the verified caller ID.
      await requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+14155550199", about: "Agendar" });
      // Brazil (+55) call omits caller ID and goes out from the calling line's number.
      await requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+5511999998888", about: "Brasil" });
      // Calling the user's own number omits caller ID (would be calling self from self).
      await requestPhoneCall(d, f.owner.id, f.org.id, { target: "me", about: "Resumo" });
      // Disabling caller ID omits `from` even on US numbers.
      await setUseMyCallerId(d, f.owner.id, false);
      await requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+14155550198", about: "Sem caller ID" });

      const dialed = mock.requests.filter((r) => r.path === "/call").map((r) => r.body);
      expect(dialed[0]).toMatchObject({ to: "+14155550199", from: "+14155550101" });
      expect(dialed[1]).toMatchObject({ to: "+5511999998888" });
      expect(dialed[1]?.from).toBeUndefined();
      expect(dialed[2]).toMatchObject({ to: "+14155550101" });
      expect(dialed[2]?.from).toBeUndefined();
      expect(dialed[3]).toMatchObject({ to: "+14155550198" });
      expect(dialed[3]?.from).toBeUndefined();
    } finally {
      await unsub();
    }
  });
});

describe("review fixes (docs/adr/doug-0035-phone-calls.md)", () => {
  /** A calling service whose final report lands while it answers an end or a takeover. */
  function racingService(onControl: () => Promise<void>) {
    const inner = richService();
    const fetch: typeof globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === "/call/CA-LIVE-1/end" || path === "/call/CA-LIVE-1/takeover") await onControl();
      return inner.fetch(url, init);
    }) as typeof globalThis.fetch;
    return { ...inner, fetch };
  }

  test("a final report that lands during end or takeover keeps the call ended", async () => {
    f = await setup({ rightHand: true });
    let report: () => Promise<void> = async () => {};
    const mock = racingService(() => report());
    const d = deps(mock.fetch);
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });

    const placed = await requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+14155550199", about: "A" });
    const reportUrl = String(mock.requests.find((r) => r.path === "/call")?.body?.report ?? "");
    const reportOnce = async () => {
      report = async () => {};
      await handlePhoneCallReport(d, placed.call.id, reportUrl.split("/").at(-1) as string, {
        status: "ended",
        seconds: 30,
        lines: [{ who: "person", text: "Tchau" }],
      });
    };
    report = reportOnce;
    expect(await endPhoneCall(d, f.owner.id, f.org.id, placed.call.id)).toMatchObject({ status: "ended" });
    const [ended] = await f.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(ended?.status).toBe("ended");
    expect(ended?.endedAt).not.toBeNull();

    const second = await requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+14155550198", about: "B" });
    const secondReport = String(mock.requests.filter((r) => r.path === "/call")[1]?.body?.report ?? "");
    report = async () => {
      report = async () => {};
      await handlePhoneCallReport(d, second.call.id, secondReport.split("/").at(-1) as string, {
        status: "ended",
        seconds: 12,
        lines: [{ who: "person", text: "Oi" }],
      });
    };
    await expect(takeOverPhoneCall(d, f.owner.id, f.org.id, second.call.id)).rejects.toMatchObject({
      code: "phone.call_ended",
    });
    const [after] = await f.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, second.call.id));
    expect(after).toMatchObject({ status: "ended", takenOverBy: null });
  });

  test("the server's own line: GPT-Live needs a payer, always has a time limit, and is charged once", async () => {
    f = await setup({ rightHand: true });
    const mock = richService();
    const house = { url: mock.HOUSE_URL, token: mock.HOUSE_TOKEN };
    const ask = (d: PhoneDeps) =>
      requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+14155550199", about: "Confirmar" });
    const dialed = () => mock.requests.filter((r) => r.path === "/call");

    await expect(ask({ ...deps(mock.fetch), houseLine: house })).rejects.toMatchObject({ code: "phone.no_wallet" });
    await expect(
      ask({ ...deps(mock.fetch, wallet(100_000, 100, "relay").media), houseLine: house }),
    ).rejects.toMatchObject({ code: "phone.no_wallet" });
    await expect(ask({ ...deps(mock.fetch, wallet(50).media), houseLine: house })).rejects.toMatchObject({
      code: "phone.no_credits",
    });
    expect(dialed()).toHaveLength(0);

    // 134 credits a minute at the default price (US$ 0.116 × 1,000 × 1.15, rounded up).
    const rich = wallet(1340);
    const d: PhoneDeps = { ...deps(mock.fetch, rich.media), houseLine: house };
    const placed = await ask(d);
    const sent = dialed()[0]?.body as { engine: string; maxSeconds: number; report: string };
    expect(sent).toMatchObject({ engine: "gpt-live", maxSeconds: 600 });
    const secret = sent.report.split("/").at(-1) as string;
    const report = { status: "ended", seconds: 60, lines: [{ who: "person", text: "Ok" }] };
    expect(await handlePhoneCallReport(d, placed.call.id, secret, report)).toBe(true);
    expect(await handlePhoneCallReport(d, placed.call.id, secret, report)).toBe(false);
    expect(rich.usage).toEqual([
      {
        orgId: f.org.id,
        idempotencyKey: `phone-call:${placed.call.id}`,
        service: "gpt-live",
        costNanoUsd: 116_000_000,
      },
    ]);
    const [row] = await f.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(row?.credits).toBe(133);

    // An owner's own line with GPT-Live is the owner's service to pay: no wallet asked, no time limit sent.
    await savePhoneLine(d, f.owner.id, f.org.id, { url: URL_, token: TOKEN });
    await ask({ ...deps(mock.fetch), houseLine: house });
    expect(dialed()[1]?.body?.maxSeconds).toBeUndefined();
  });

  test("checking a number again keeps the verified one until the new check succeeds", async () => {
    f = await setup({ rightHand: true });
    const mock = richService();
    const d: PhoneDeps = {
      ...deps(mock.fetch, wallet(10_000).media),
      houseLine: { url: mock.HOUSE_URL, token: mock.HOUSE_TOKEN },
    };
    const hookOf = (i: number) =>
      String(mock.requests.filter((r) => r.path === "/caller-id/verify")[i]?.body?.report ?? "")
        .split("/")
        .at(-1) as string;

    await startPhoneCallerIdVerification(d, f.owner.id, f.org.id, "+14155550101");
    expect(await handlePhoneVerifyReport(d, f.owner.id, hookOf(0), { status: "verified" })).toBe(true);

    // A new check is pending: the verified number still serves, the pending one is only pending.
    await startPhoneCallerIdVerification(d, f.owner.id, f.org.id, "+14155550102");
    expect(await myPhoneProfile(d, f.owner.id, f.org.id)).toMatchObject({
      number: "+14155550101",
      verified: true,
      pending: { number: "+14155550102" },
    });
    await requestPhoneCall(d, f.owner.id, f.org.id, { target: "other", to: "+14155550199", about: "Durante" });
    expect(mock.requests.filter((r) => r.path === "/call")[0]?.body?.from).toBe("+14155550101");

    // It fails: the verified number stays.
    expect(await handlePhoneVerifyReport(d, f.owner.id, hookOf(1), { status: "failed" })).toBe(true);
    expect(await myPhoneProfile(d, f.owner.id, f.org.id)).toEqual({
      number: "+14155550101",
      verified: true,
      useAsCallerId: true,
      pending: null,
    });

    // Another one succeeds: it replaces the verified number.
    await startPhoneCallerIdVerification(d, f.owner.id, f.org.id, "+14155550103");
    expect(await handlePhoneVerifyReport(d, f.owner.id, hookOf(2), { status: "verified" })).toBe(true);
    expect(await myPhoneProfile(d, f.owner.id, f.org.id)).toMatchObject({ number: "+14155550103", verified: true });
  });

  test("the person's socket closes with a code it may send, whatever the service's closed with", () => {
    expect(clientCloseCode(undefined)).toBe(1000);
    expect(clientCloseCode(1000)).toBe(1000);
    expect(clientCloseCode(4001)).toBe(4001);
    expect(clientCloseCode(3000)).toBe(3000);
    for (const reserved of [1005, 1006, 1015, 1001, 2999, 5000]) expect(clientCloseCode(reserved)).toBe(1011);

    const ticket = issuePhoneRelayTicket({
      callId: "call-1",
      orgId: "org-1",
      userId: "user-1",
      upstreamUrl: "wss://ligar.example.com/stream",
      upstreamToken: "tok",
      sampleRate: 24000,
    }).ticket;
    const closes: (number | undefined)[] = [];
    let upstreamClose: ((code?: number, reason?: string) => void) | null = null;
    openPhoneRelay(
      ticket,
      { text: () => {}, binary: () => {}, close: (code) => closes.push(code) },
      {
        openSocket: (_url, _token, cb) => {
          upstreamClose = cb.close;
          return { send: () => {}, close: () => {} };
        },
      },
    );
    (upstreamClose as unknown as (code?: number, reason?: string) => void)(1006, "");
    expect(closes).toEqual([1011]);
  });
});
