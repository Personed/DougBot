import { afterEach, describe, expect, test } from "bun:test";
import {
  createFakeComposioClient,
  createFakeMailConnector,
  createGoogleMailAdapter,
  type MailAdapters,
} from "@talos/adapters";
import { and, eq, isNull, schema } from "@talos/db";
import {
  type ConnectorDeps,
  completeComposioConnect,
  completeOAuth,
  createLocalKeyWrapper,
  createRoutine,
  type MailDeps,
  migrateComposioGmailToGoogle,
  type OAuthApps,
  pollMailWatches,
  type RoutineDeps,
  renewGoogleMailWatches,
  setAgentMail,
  startComposioConnect,
  startOAuth,
} from "../src";
import { agentMailPolicy } from "../src/mail/policies";
import { type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const cur = f;
  f = undefined as unknown as Fixture;
  await cur?.close();
});

const OAUTH_APPS: OAuthApps = {
  "google-workspace": {
    clientId: "goog-client-id",
    clientSecret: "goog-client-secret",
    bundles: ["calendar", "drive", "gmail"],
  },
};

function createGoogleMailHttpMock() {
  const state = {
    currentEmail: "direct@acme.com",
    currentSub: "sub-direct",
    profileHistoryId: "2000",
    nextHistoryId: "2050",
    historyMode: "delta" as "delta" | "expired" | "empty",
    historyCalls: [] as string[],
    watchCalls: [] as Array<{ topicName: string }>,
    watchExpirationMs: Date.now() + 7 * 86_400_000,
    messages: new Map<string, { from: string; subject: string; snippet: string }>([
      ["msg-g1", { from: "buyer@client.io", subject: "PO #99", snippet: "Attached is the PO." }],
    ]),
  };

  const http = (async (inputUrl: string | URL, init?: RequestInit) => {
    const url = String(inputUrl);
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({
        access_token: "ya29.mail-access",
        refresh_token: "1//mail-refresh",
        expires_in: 3600,
        scope:
          "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.send",
      });
    }
    if (url.startsWith("https://www.googleapis.com/oauth2/v2/userinfo")) {
      return Response.json({ id: state.currentSub, email: state.currentEmail, name: "Google User" });
    }
    if (url.includes("/gmail/v1/users/me/profile")) {
      return Response.json({ emailAddress: state.currentEmail, historyId: state.profileHistoryId });
    }
    if (url.includes("/gmail/v1/users/me/watch") && method === "POST") {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { topicName: string };
      state.watchCalls.push({ topicName: parsed.topicName });
      return Response.json({ historyId: state.profileHistoryId, expiration: String(state.watchExpirationMs) });
    }
    if (url.includes("/gmail/v1/users/me/history")) {
      const startHistoryId = new URL(url).searchParams.get("startHistoryId") ?? "";
      state.historyCalls.push(startHistoryId);
      if (state.historyMode === "expired") {
        return Response.json({ error: { code: 404, message: "Start history id too old" } }, { status: 404 });
      }
      if (state.historyMode === "empty") {
        return Response.json({ historyId: state.nextHistoryId });
      }
      return Response.json({
        historyId: state.nextHistoryId,
        history: [
          {
            messagesAdded: [...state.messages.keys()].map((id) => ({ message: { id, labelIds: ["INBOX"] } })),
          },
        ],
      });
    }
    if (url.includes("/gmail/v1/users/me/messages?") && method === "GET") {
      return Response.json({
        messages: [...state.messages.keys()].map((id) => ({ id, threadId: `thr-${id}` })),
      });
    }
    const msgMatch = url.match(/\/gmail\/v1\/users\/me\/messages\/([^/?]+)/);
    if (msgMatch && method === "GET") {
      const id = decodeURIComponent(msgMatch[1]!);
      const m = state.messages.get(id);
      if (!m) return Response.json({ error: { code: 404 } }, { status: 404 });
      return Response.json({
        id,
        threadId: `thr-${id}`,
        labelIds: ["INBOX", "UNREAD"],
        snippet: m.snippet,
        payload: {
          headers: [
            { name: "From", value: m.from },
            { name: "To", value: state.currentEmail },
            { name: "Subject", value: m.subject },
            { name: "Date", value: new Date().toISOString() },
          ],
        },
      });
    }
    return new Response(`Unhandled URL: ${method} ${url}`, { status: 404 });
  }) as unknown as typeof fetch;

  return { http, state };
}

describe("unified native Gmail sync, coexistence, migration, polling, and watch renewal", () => {
  test("coexistence with active Composio Gmail and lossless migration preserve policies, watches, and scopes", async () => {
    f = await setup();
    const { http, state } = createGoogleMailHttpMock();
    const box = createFakeMailConnector();
    const composio = createFakeComposioClient();
    const googleAdapter = createGoogleMailAdapter({ fetch: http });

    const mail: MailAdapters = {
      composio: { client: composio.client, connector: box.connector },
      google: googleAdapter,
      imap: null,
    };
    const keyWrappers = [createLocalKeyWrapper(SECRET)];
    const mailDeps: MailDeps = {
      db: f.db,
      keyWrappers,
      mail,
      oauthApps: OAUTH_APPS,
      http,
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      composioPollMs: 0,
    };
    const connDeps: ConnectorDeps = {
      db: f.db,
      keyWrappers,
      publicUrl: "https://chat.example.com",
      oauthApps: OAUTH_APPS,
      http,
    };

    // 1. Connect Composio Gmail on shared@acme.com with custom policy + routine watch.
    const startedComp = await startComposioConnect(mailDeps, f.owner.id, f.org.id, { provider: "gmail" });
    const link = composio.state.links.at(-1)!;
    composio.activate(link.connectedAccountId, "shared@acme.com");
    await completeComposioConnect(mailDeps, startedComp.accountId);

    await setAgentMail(f.db, f.owner.id, f.org.id, f.agent.id, startedComp.accountId, {
      level: "read_write",
      canDelete: false,
      policy: {
        folders: [],
        senders: ["vip@client.io"],
        windowDays: 7,
        allowedRecipients: ["client.io"],
        dailySendCap: 12,
        sendWithoutAsking: false,
        fromAddress: null,
      },
    });
    const rDeps: RoutineDeps = { db: f.db, pubsub: f.pubsub, mail };
    const routine = await createRoutine(rDeps, f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: "Handle VIP mail",
      target: { type: "dm" },
      trigger: { type: "email", accountId: startedComp.accountId, folder: "INBOX", filter: { subject: "PO" } },
    });
    expect(composio.state.triggers.size).toBe(1);

    // 2. Connect native Google Workspace on the SAME email: active Composio mailbox stays untouched until migrated.
    state.currentEmail = "shared@acme.com";
    state.currentSub = "sub-shared";
    const s1 = await startOAuth(connDeps, f.owner.id, f.org.id, "google-workspace", {
      returnTo: "/settings/connectors",
      bundles: ["gmail"],
    });
    const c1 = (
      await completeOAuth(
        connDeps,
        { id: f.owner.id },
        { state: new URL(s1.authorizeUrl).searchParams.get("state")!, code: "code-1" },
      )
    ).connection;

    const accountsBeforeMigrate = await f.db
      .select()
      .from(schema.mailAccounts)
      .where(and(eq(schema.mailAccounts.orgId, f.org.id), isNull(schema.mailAccounts.revokedAt)));
    expect(accountsBeforeMigrate).toHaveLength(1);
    expect(accountsBeforeMigrate[0]?.via).toBe("composio");

    // 3. Explicit lossless migration switches via -> google and preserves policies, watches, and agent grants.
    const migrated = await migrateComposioGmailToGoogle(mailDeps, f.owner.id, f.org.id, startedComp.accountId, c1.id);
    expect(migrated.via).toBe("google");
    expect(migrated.status).toBe("active");
    expect(composio.state.triggers.size).toBe(0);

    const policy = await agentMailPolicy(f.db, f.org.id, f.agent.id, startedComp.accountId);
    expect(policy.senders).toEqual(["vip@client.io"]);
    expect(policy.windowDays).toBe(7);
    expect(policy.allowedRecipients).toEqual(["@client.io"]);
    expect(policy.dailySendCap).toBe(12);

    const [watch] = await f.db.select().from(schema.mailWatches).where(eq(schema.mailWatches.routineId, routine.id));
    expect(watch?.accountId).toBe(startedComp.accountId);
    expect(watch?.externalTriggerId).toBeNull();

    const grants = await f.db
      .select()
      .from(schema.agentScopes)
      .where(
        and(eq(schema.agentScopes.agentId, f.agent.id), eq(schema.agentScopes.connectionId, startedComp.accountId)),
      );
    expect(grants.map((g) => g.scope).sort()).toEqual(["mail:draft", "mail:organize", "mail:read", "mail:send"]);
  });

  test("pollMailWatches advances history.list cursor, recovers from 404 expired historyId, and renewGoogleMailWatches renews expiring watches", async () => {
    f = await setup();
    const { http, state } = createGoogleMailHttpMock();
    const googleAdapter = createGoogleMailAdapter({ fetch: http });
    const mail: MailAdapters = { composio: null, google: googleAdapter, imap: null };
    const keyWrappers = [createLocalKeyWrapper(SECRET)];
    const pubsubTopic = "projects/demo/topics/gmail-events";
    const mailDeps: MailDeps = {
      db: f.db,
      keyWrappers,
      mail,
      oauthApps: OAUTH_APPS,
      http,
      pubsubTopic,
      publicUrl: "https://chat.example.com",
      composioPollMs: 0,
    };
    const connDeps: ConnectorDeps = {
      db: f.db,
      keyWrappers,
      publicUrl: "https://chat.example.com",
      oauthApps: OAUTH_APPS,
      http,
    };

    const s = await startOAuth(connDeps, f.owner.id, f.org.id, "google-workspace", {
      returnTo: "/settings/connectors",
      bundles: ["gmail"],
    });
    const c = (
      await completeOAuth(
        connDeps,
        { id: f.owner.id },
        { state: new URL(s.authorizeUrl).searchParams.get("state")!, code: "code-1" },
      )
    ).connection;

    const [mailbox] = await f.db
      .select()
      .from(schema.mailAccounts)
      .where(eq(schema.mailAccounts.connectorConnectionId, c.id));
    expect(mailbox).toBeDefined();

    await setAgentMail(f.db, f.owner.id, f.org.id, f.agent.id, mailbox!.id, {
      level: "read",
      canDelete: false,
      policy: {
        folders: [],
        senders: [],
        windowDays: null,
        allowedRecipients: [],
        dailySendCap: 25,
        sendWithoutAsking: false,
        fromAddress: null,
      },
    });

    const routine = await createRoutine(
      {
        db: f.db,
        pubsub: f.pubsub,
        mail,
        keyWrappers,
      },
      f.owner.id,
      f.org.id,
      {
        agentId: f.agent.id,
        prompt: "Watch native Gmail",
        target: { type: "dm" },
        trigger: { type: "email", accountId: mailbox!.id, folder: "INBOX" },
      },
    );

    const readWatch = async () =>
      (await f.db.select().from(schema.mailWatches).where(eq(schema.mailWatches.routineId, routine.id)))[0]!;

    // Reset cursor so we verify initial cursor establishment -> delta history.list -> 404 recovery.
    await f.db
      .update(schema.mailWatches)
      .set({ cursor: null, pushExpiresAt: null })
      .where(eq(schema.mailWatches.routineId, routine.id));

    // Poll 1: establishes baseline historyId = 2000 without firing duplicate backlog.
    const r1 = await pollMailWatches(mailDeps, { intervalMs: 0 });
    expect(r1.checked).toBe(1);
    expect(r1.fired).toBe(0);
    expect((await readWatch()).cursor).toBe("2000");

    // Poll 2: delta history.list sees msg-g1 and fires routine + advances cursor to 2050.
    const r2 = await pollMailWatches(mailDeps, { intervalMs: 0 });
    expect(r2.checked).toBe(1);
    expect(r2.fired).toBe(1);
    expect((await readWatch()).cursor).toBe("2050");
    expect(state.historyCalls).toEqual(["2000"]);

    // Poll 3: 404 expired historyId recovers cleanly by re-baselining from profile historyId = 3000.
    state.historyMode = "expired";
    state.profileHistoryId = "3000";
    const r3 = await pollMailWatches(mailDeps, { intervalMs: 0 });
    expect(r3.checked).toBe(1);
    expect(r3.failed).toBe(0);
    expect((await readWatch()).status).toBe("active");
    expect((await readWatch()).cursor).toBe("3000");

    // Watch renewal: pushExpiresAt is null -> renews and sets pushExpiresAt (~7 days).
    const ren1 = await renewGoogleMailWatches(mailDeps, pubsubTopic);
    expect(ren1.renewed).toBe(1);
    expect(ren1.failed).toBe(0);
    expect(state.watchCalls).toEqual([{ topicName: pubsubTopic }]);
    expect((await readWatch()).pushExpiresAt).not.toBeNull();

    // Subsequent run within >6 days left -> skipped.
    const ren2 = await renewGoogleMailWatches(mailDeps, pubsubTopic);
    expect(ren2.renewed).toBe(0);
  });
});
