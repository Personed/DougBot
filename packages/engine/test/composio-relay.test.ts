import { afterEach, describe, expect, test } from "bun:test";
import {
  ComposioLimitError,
  ComposioRelayRefusedError,
  type ComposioTool,
  createComposioMailConnector,
  createComposioRelayClient,
  createFakeComposioClient,
  createMemoryRateLimiter,
} from "@talos/adapters";
import { eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import {
  acceptCustomSuggestion,
  appsCatalog,
  authenticateComposioRelay,
  COMPOSIO_RELAY_FORWARD_JOB,
  type ComposioRelayDeps,
  type CustomDeps,
  completeOAuth,
  composioFailure,
  composioRelayCredentials,
  composioRelayForwardHandler,
  composioToolkitUrl,
  connectCustomServer,
  createConnectionRequestToolSource,
  drainOutbox,
  forwardRelayEvent,
  listRelayInstallations,
  mcpPreset,
  meterComposio,
  postPersonMessage,
  RIGHT_HAND_RESOLVE,
  registerComposioRelay,
  relayConnectLink,
  relayCreateMailTrigger,
  relayDeleteAccount,
  relayDeleteTrigger,
  relayExecute,
  relayGetAccount,
  relayListTools,
  relayUserId,
  type ServerCatalog,
  setRelayInstallationBlocked,
  signStandardWebhook,
  syncCustomTools,
  type ToolContext,
  withComposio,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// TALOS's connector relay (docs/adr/doug-0072-connectors-via-talos.md): a self-hosted server without a Composio key
// reaches Composio's apps through talos.app. Here both sides share one test database (their tables differ): the
// relay's logic with a fake Composio behind it, and the self-host's relay client talking to it through `fetch`.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const RELAY = "https://talos.example/api/composio-relay/v1";
const SELF = "https://chat.customer.example";
const IG = composioToolkitUrl("instagram");
const IG_VERSION = mcpPreset("instagram")?.composio?.version ?? "";

const tool = (slug: string, tags: string[] = []): ComposioTool => ({
  slug,
  description: `${slug} (fake)`,
  inputSchema: { type: "object", properties: { caption: { type: "string" } } },
  tags,
});

/** The relay as the server routes run it: the same functions behind the same paths, answered as the routes answer. */
function fakeRelay(relay: ComposioRelayDeps) {
  const calls: string[] = [];
  const relayFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/composio-relay/v1", "");
    calls.push(path);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const headers = new Headers(init?.headers);
    const answer = (status: number, json: unknown) =>
      new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
    if (path === "/instances") return answer(201, await registerComposioRelay(relay, body));
    const who = await authenticateComposioRelay(
      relay.db,
      headers.get("authorization"),
      headers.get("x-talos-public-url"),
    );
    if (who === "unauthorized") return answer(401, { error: { code: "unauthorized", message: "unknown" } });
    if (who === "blocked") return answer(403, { error: { code: "blocked", message: "cut off" } });
    try {
      switch (path) {
        case "/connect-links":
          return answer(200, await relayConnectLink(relay, who, body));
        case "/accounts/get":
          return answer(200, await relayGetAccount(relay, who, body));
        case "/accounts/delete":
          await relayDeleteAccount(relay, who, body);
          return answer(200, { ok: true });
        case "/tools/list":
          return answer(200, { tools: await relayListTools(relay, body) });
        case "/tools/execute":
          return answer(200, { data: await relayExecute(relay, who, body) });
        case "/triggers/mail":
          return answer(200, await relayCreateMailTrigger(relay, who, body));
        case "/triggers/delete":
          await relayDeleteTrigger(relay, who, body);
          return answer(200, { ok: true });
      }
    } catch (error) {
      const code = (error as { code?: string }).code ?? "error";
      return answer(code === "monthly_limit" ? 429 : 400, { error: { code, message: String(error) } });
    }
    return answer(404, { error: { code: "not_found", message: "no route" } });
  }) as typeof globalThis.fetch;
  return { fetch: relayFetch, calls };
}

async function world() {
  f = await setup();
  const fake = createFakeComposioClient();
  fake.addTools("instagram", IG_VERSION, [
    tool("INSTAGRAM_GET_USER_INFO", ["readOnlyHint"]),
    tool("INSTAGRAM_POST_IG_USER_MEDIA"),
    tool("INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH"),
  ]);
  fake.answer("INSTAGRAM_GET_USER_INFO", () => ({ id: "17841", username: "acme.oficial" }));
  fake.answer("INSTAGRAM_POST_IG_USER_MEDIA", (args: Record<string, unknown>) => ({ id: "c1", caption: args.caption }));
  const relay: ComposioRelayDeps = {
    db: f.db,
    client: fake.client,
    rateLimiter: createMemoryRateLimiter(),
    keyWrappers: () => [f.keyWrapper],
    monthlyCap: 0,
  };
  const wire = fakeRelay(relay);
  const selfHost = (publicUrl = SELF) =>
    createComposioRelayClient({
      url: RELAY,
      credentials: composioRelayCredentials(f.db, () => [f.keyWrapper], RELAY),
      publicUrl,
      fetch: wire.fetch,
      beforeToolCall: meterComposio({ db: f.db, cap: 0 }),
    });
  const client = selfHost();
  const composio = { client };
  const connectVia = withComposio(async () => {
    throw new Error("no MCP server in this test");
  }, composio);
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: SELF,
    resolveHost: async () => ["93.184.216.34"],
    connect: connectVia,
    composio,
    composioPollMs: 0,
  };
  /** Connects Instagram as the owner, through the relay, as the callback finishes it. */
  const connect = async () => {
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, { serverUrl: IG, returnTo: "/org/x" });
    if (started.status !== "oauth") throw new Error(`expected oauth, got ${started.status}`);
    const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
    const code = fake.state.links.at(-1)?.connectedAccountId ?? "";
    fake.activate(code, "", "acme.oficial");
    const done = await completeOAuth(deps, { id: f.owner.id }, { state, code });
    await syncCustomTools(deps, done.connection);
    await acceptCustomSuggestion(deps, f.owner.id, f.org.id, done.connection.id);
    return { ...done, code };
  };
  return {
    fake,
    relay,
    wire,
    client,
    composio,
    deps,
    connect,
    selfHost,
    open: (c: Parameters<typeof connectVia>[0]) => connectVia(c, {}),
  };
}

async function ctxOf(): Promise<ToolContext> {
  const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "publica no instagram do cliente",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
}

describe("a self-hosted server through the relay", () => {
  test("connects Instagram with no key of its own and runs its tools; the relay namespaces and keeps the account", async () => {
    const { fake, wire, connect, open } = await world();
    const { connection, code } = await connect();
    // Registered once, by itself, with its address.
    expect(wire.calls[0]).toBe("/instances");
    const [installation] = await f.db.select().from(schema.composioRelayInstallations);
    expect(installation?.publicUrl).toBe(SELF);
    // Composio saw the installation's own user id under the installation's id, never the bare one.
    const link = fake.state.links.at(-1);
    expect(link?.userId).toBe(relayUserId(installation?.id ?? "", `org_${f.org.id}`));
    expect(link?.callbackUrl.startsWith(`${SELF}/`)).toBe(true);
    const [kept] = await f.db.select().from(schema.composioRelayAccounts);
    expect(kept).toMatchObject({ connectedAccountId: code, installationId: installation?.id, toolkit: "instagram" });
    // The self-host's credentials are sealed: no secret in the clear.
    const [mine] = await f.db.select().from(schema.instanceComposioRelay);
    expect(mine?.instanceId).toBe(installation?.id ?? "");
    expect(mine?.secret).not.toContain(installation?.secretHash ?? "-");
    expect(JSON.parse(mine?.secret ?? "{}").ciphertext).toBeString();

    // Its tools run through the relay, as the agent calls them.
    const session = await open(connection);
    const tools = await session.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_user_info",
      "post_ig_user_media",
      "post_ig_user_media_publish",
    ]);
    const out = await session.callTool("post_ig_user_media", { caption: "Lançamento" });
    expect(out.isError).toBe(false);
    expect(out.data).toEqual({ id: "c1", caption: "Lançamento" });
    expect(fake.state.executions.at(-1)?.account.userId).toBe(link?.userId ?? "");
    // TALOS sees what it cost, per installation and toolkit.
    const [usage] = await f.db.select().from(schema.composioRelayUsageDays);
    expect(usage).toMatchObject({ toolkit: "instagram", connections: 1 });
    expect(usage?.executions).toBeGreaterThanOrEqual(1);
    const listed = await listRelayInstallations(f.db, { from: "2020-01-01", to: "2100-01-01" });
    expect(listed[0]).toMatchObject({
      id: installation?.id,
      host: "chat.customer.example",
      accounts: 1,
      blocked: false,
    });
    // The workspace's own count goes on too (its `COMPOSIO_CALLS_PER_MONTH`).
    const [own] = await f.db.select().from(schema.composioUsage);
    expect(own?.calls).toBeGreaterThanOrEqual(1);
  });

  test("another installation can't read, run or delete the first one's account", async () => {
    const { fake, relay, connect } = await world();
    const { code } = await connect();
    const other = await registerComposioRelay(relay, { publicUrl: "https://other.example" });
    const [them] = await f.db
      .select()
      .from(schema.composioRelayInstallations)
      .where(eq(schema.composioRelayInstallations.id, other.instanceId));
    if (!them) throw new Error("no installation");
    const userId = `org_${f.org.id}`;
    expect(await relayGetAccount(relay, them, { id: code, userId, readAddress: false })).toEqual({
      status: "failed",
      address: null,
    });
    await expect(
      relayExecute(relay, them, {
        slug: "INSTAGRAM_GET_USER_INFO",
        account: { connectedAccountId: code, userId, toolkit: "instagram" },
        args: {},
      }),
    ).rejects.toThrow("Not one of this installation's accounts");
    await relayDeleteAccount(relay, them, { id: code });
    expect(fake.state.deletedAccounts).toEqual([]);
    // An action of another toolkit, a toolkit TALOS doesn't offer, a user id that isn't a workspace's: refused.
    const [mine] = await f.db
      .select()
      .from(schema.composioRelayInstallations)
      .where(eq(schema.composioRelayInstallations.publicUrl, SELF));
    if (!mine) throw new Error("no installation");
    await expect(
      relayExecute(relay, mine, {
        slug: "GMAIL_SEND_EMAIL",
        account: { connectedAccountId: code, userId, toolkit: "instagram" },
        args: {},
      }),
    ).rejects.toThrow("is not an action of instagram");
    await expect(relayListTools(relay, { toolkit: "github", version: "1" })).rejects.toThrow("not one TALOS offers");
    expect(() => relayUserId(mine.id, "relay_x_org_y")).toThrow();
    // Deleting through the relay never revokes at the provider: the grant is shared across TALOS's project.
    await relayDeleteAccount(relay, mine, { id: code });
    expect(fake.state.grantsKept).toEqual([code]);
  });

  test("the monthly cap and the operator's switch stop an installation, in the words the agent reads", async () => {
    const { client, connect, open, relay } = await world();
    const { connection } = await connect();
    // One more call this month than connecting made (it read the account once).
    const [counted] = await f.db.select().from(schema.composioRelayInstallations);
    relay.monthlyCap = (counted?.monthCalls ?? 0) + 1;
    const session = await open(connection);
    const first = await session.callTool("get_user_info", {});
    expect(first.isError).toBe(false);
    // Past the month's cap: the relay refuses before Composio is called.
    const over = await session.callTool("get_user_info", {}).catch((e: unknown) => e);
    expect(over).toBeInstanceOf(ComposioLimitError);
    expect((await composioFailure({ db: f.db }, connection, over)).data.code).toBe("composio.monthly_limit");
    expect(String((over as Error).message)).toContain("calls to apps through TALOS this month");

    const [installation] = await f.db.select().from(schema.composioRelayInstallations);
    await setRelayInstallationBlocked({ db: f.db, client: relay.client }, installation?.id ?? "", true);
    const refused = await client.listTools("instagram", IG_VERSION).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ComposioRelayRefusedError);
    const said = await composioFailure({ db: f.db }, connection, refused);
    expect(said.data.code).toBe("composio.relay_blocked");
    expect(said.content).toContain("COMPOSIO_API_KEY");
  });

  test("a forgotten installation registers again on its own (401), and Composio's events reach it signed", async () => {
    const { client, connect, wire, relay } = await world();
    const { code } = await connect();
    // The relay lost it: the next call registers again and goes on.
    await f.db.delete(schema.composioRelayInstallations);
    const tools = await client.listTools("instagram", IG_VERSION);
    expect(tools.length).toBe(3);
    expect(wire.calls.filter((c) => c === "/instances").length).toBe(2);

    // An event about one of its accounts is handed on, signed with its webhook secret, and the self-host accepts it.
    const [installation] = await f.db.select().from(schema.composioRelayInstallations);
    await f.db.insert(schema.composioRelayAccounts).values({
      connectedAccountId: code,
      installationId: installation?.id ?? "",
      toolkit: "instagram",
      userId: "x",
    });
    const body = JSON.stringify({ type: "composio.connected_account.expired", data: { id: code } });
    expect(await forwardRelayEvent(f.db, { type: "account.expired", connectedAccountId: code }, body)).toBe(true);
    expect(await forwardRelayEvent(f.db, { type: "account.expired", connectedAccountId: "ca_nobody" }, body)).toBe(
      false,
    );
    const posted: { url: string; headers: Headers; body: string }[] = [];
    const handler = composioRelayForwardHandler({
      db: f.db,
      keyWrappers: relay.keyWrappers,
      fetch: (async (url: string, init: RequestInit) => {
        posted.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
        return new Response("{}", { status: 202 });
      }) as unknown as typeof fetch,
    });
    await drainOutbox(f.db, { [COMPOSIO_RELAY_FORWARD_JOB]: handler });
    expect(posted.map((p) => p.url)).toEqual([`${SELF}/api/webhooks/composio`]);
    const event = await client.verifyWebhook(posted[0]?.headers ?? new Headers(), posted[0]?.body ?? "");
    expect(event).toEqual({ type: "account.expired", connectedAccountId: code });
    // A body signed with anything else is refused.
    const forged = new Headers({
      "webhook-id": "x",
      "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
      "webhook-signature": signStandardWebhook("whsec_b3RoZXI=", "x", Math.floor(Date.now() / 1000), body),
    });
    await expect(Promise.resolve(client.verifyWebhook(forged, body))).rejects.toThrow("signature");
  });
});

// ── The Doug knows the catalog ─────────────────────────────────────────────

const reply = (req: ModelRequest) => {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  if (last.includes("tool_result")) return { chunks: ["ok"] };
  if (last.includes("instagram"))
    return {
      chunks: [],
      toolUses: [
        {
          name: "request_connection",
          input: { service: "Instagram", why: "Para publicar no Instagram do cliente.", next: "publish the post" },
        },
      ],
    };
  return { chunks: ["ok"] };
};

describe("the catalog the Doug reads", () => {
  test("the right hand's prompt points at apps_catalog before calling an app unavailable", () => {
    expect(RIGHT_HAND_RESOLVE).toContain("apps_catalog");
    expect(RIGHT_HAND_RESOLVE).toContain("before calling an app unavailable");
  });

  test("a workspace without Instagram, on a server through the relay: Instagram is ready to connect and its card goes out", async () => {
    const relayed = await world();
    await f.close();
    // As the server builds it: the mail adapters hold the same client (Gmail and Outlook through it too).
    const catalog: ServerCatalog = {
      oauthApps: {},
      composio: relayed.composio,
      mail: {
        composio: { client: relayed.client, connector: createComposioMailConnector(relayed.client) },
        imap: null,
      },
    };
    f = await setup({ reply: reply as never, toolSources: [createConnectionRequestToolSource({ catalog })] });
    // Asked to post, the agent asks for Instagram with the card: never "it's off here".
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev publica no instagram do cliente",
    });
    await drainOutbox(f.db, f.handlers);
    const rows = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id));
    const card = rows.find((m) => (m.meta.actionCard as { kind?: string } | undefined)?.kind === "connect_app");
    expect((card?.meta.actionCard as { params?: { connector?: string } } | undefined)?.params?.connector).toBe(
      "instagram",
    );
    expect(msg.id).toBeString();
    const ctx = await ctxOf();
    const [, catalogTool] = await createConnectionRequestToolSource({ catalog }).tools(ctx);
    if (!catalogTool) throw new Error("no apps_catalog");
    expect(catalogTool.name).toBe("apps_catalog");

    const all = await catalogTool.execute({}, ctx);
    expect(all.content).toMatch(
      /Ready to connect in one tap \(request_connection[^\n]*\n(?:.*\n)*.*social: [^\n]*Instagram/,
    );
    expect(all.content).not.toMatch(/Unavailable[^\n]*(Instagram|Gmail|Outlook)/);
    const one = await catalogTool.execute({ app: "instagram" }, ctx);
    expect(one.content).toContain("Instagram (social)");
    expect(one.content).toContain("post ig user media publish");
    expect(one.content).toContain('request_connection (service "Instagram")');
    expect(one.content).not.toMatch(/desligad|turn it on|unavailable/i);

    const apps = await appsCatalog(f.db, f.org.id, catalog, f.owner.id);
    expect(apps.find((a) => a.id === "instagram")).toMatchObject({ state: "not_connected", viaComposio: true });
  });

  test("with the relay off and no key, the agent hears exactly why and who acts, not a guess", async () => {
    f = await setup();
    const catalog: ServerCatalog = { oauthApps: {}, composio: null };
    const ctx = await ctxOf();
    const [request, catalogTool] = await createConnectionRequestToolSource({ catalog }).tools(ctx);
    const one = await catalogTool?.execute({ app: "Instagram" }, ctx);
    expect(one?.content).toContain("Not available on this installation");
    expect(one?.content).toContain("COMPOSIO_RELAY_URL=off");
    expect(one?.content).toContain("COMPOSIO_API_KEY");
    const asked = await request?.execute(
      { service: "Instagram", why: "Para publicar.", next: "publish the post" },
      { ...ctx },
    );
    expect(asked?.isError).toBe(true);
    expect(asked?.content).toContain("Whoever runs this server turns either back on");
  });
});
