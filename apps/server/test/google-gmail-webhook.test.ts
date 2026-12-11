import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { createGoogleMailAdapter } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { completeOAuth, createRoutine, setAgentMail, startOAuth } from "@talos/engine";
import { resetGoogleJwksCache } from "../src/routes/webhooks";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;

beforeEach(() => resetGoogleJwksCache());
afterEach(async () => {
  resetGoogleJwksCache();
  await t?.close();
  t = undefined as unknown as TestServer;
});

function createRsaSigner() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = {
    ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid: "test-google-key-1",
    alg: "RS256",
    use: "sig",
  };
  const signJwt = (payload: Record<string, unknown>, headerExtra: Record<string, unknown> = {}) => {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-google-key-1", ...headerExtra }),
    ).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = sign("RSA-SHA256", Buffer.from(`${header}.${body}`), privateKey).toString("base64url");
    return `${header}.${body}.${sig}`;
  };
  return { jwk, signJwt };
}

describe("POST /api/webhooks/google/gmail", () => {
  test("returns 404 when CONNECTOR_GOOGLE_PUBSUB_TOPIC is not configured", async () => {
    t = await createTestServer();
    const res = await t.app.request("/api/webhooks/google/gmail", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(404);
  });

  test("verifies Google OIDC RS256 JWT and triggers delta mail poll on valid push", async () => {
    const signer = createRsaSigner();
    const audience = "http://localhost:3000/api/webhooks/google/gmail";
    const topic = "projects/test-proj/topics/gmail-push";

    const http = (async (inputUrl: string | URL) => {
      const url = String(inputUrl);
      if (url === "https://www.googleapis.com/oauth2/v3/certs") {
        return Response.json({ keys: [signer.jwk] });
      }
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return Response.json({
          access_token: "ya29.webhook-test",
          refresh_token: "1//webhook-refresh",
          expires_in: 3600,
          scope:
            "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.send",
        });
      }
      if (url.startsWith("https://www.googleapis.com/oauth2/v2/userinfo")) {
        return Response.json({ id: "sub-hook", email: "inbox@acme.com", name: "Inbox" });
      }
      if (url.includes("/gmail/v1/users/me/profile")) {
        return Response.json({ emailAddress: "inbox@acme.com", historyId: "500" });
      }
      if (url.includes("/gmail/v1/users/me/watch")) {
        return Response.json({ historyId: "500", expiration: String(Date.now() + 7 * 86_400_000) });
      }
      if (url.includes("/gmail/v1/users/me/history")) {
        return Response.json({
          historyId: "510",
          history: [{ messagesAdded: [{ message: { id: "msg-push-1", labelIds: ["INBOX"] } }] }],
        });
      }
      if (url.includes("/gmail/v1/users/me/messages/msg-push-1")) {
        return Response.json({
          id: "msg-push-1",
          threadId: "thr-push-1",
          labelIds: ["INBOX", "UNREAD"],
          snippet: "Urgent customer question",
          payload: {
            headers: [
              { name: "From", value: "customer@outside.io" },
              { name: "To", value: "inbox@acme.com" },
              { name: "Subject", value: "Urgent push test" },
              { name: "Date", value: new Date().toISOString() },
            ],
          },
        });
      }
      return new Response(`Unhandled URL: ${url}`, { status: 404 });
    }) as unknown as typeof fetch;

    t = await createTestServer({
      http,
      mail: { composio: null, imap: null, google: createGoogleMailAdapter({ fetch: http }) },
      env: {
        CONNECTOR_GOOGLE_CLIENT_ID: "cid",
        CONNECTOR_GOOGLE_CLIENT_SECRET: "csec",
        CONNECTOR_GOOGLE_PUBSUB_TOPIC: topic,
        CONNECTOR_GOOGLE_WEBHOOK_AUDIENCE: audience,
      },
    });

    const owner = browser(t);
    const signUpRes = await signUp(owner, "owner@acme.com");
    const signed = ((await signUpRes.json()) as { user: { id: string } }).user;
    const { orgId, agentId } = await seedOrg(owner);

    const connDeps = {
      db: t.db,
      keyWrappers: [t.adapters.keyWrapper],
      publicUrl: "http://localhost:3000",
      oauthApps: {
        "google-workspace": { clientId: "cid", clientSecret: "csec", bundles: ["calendar", "drive", "gmail"] },
      },
      http,
    };
    const started = await startOAuth(connDeps, signed.id, orgId, "google-workspace", {
      returnTo: "/settings/connectors",
      bundles: ["gmail"],
    });
    const done = await completeOAuth(
      connDeps,
      { id: signed.id },
      { state: new URL(started.authorizeUrl).searchParams.get("state")!, code: "code-1" },
    );

    const [mailbox] = await t.db
      .select()
      .from(schema.mailAccounts)
      .where(eq(schema.mailAccounts.connectorConnectionId, done.connection.id));
    expect(mailbox).toBeDefined();

    await setAgentMail(t.db, signed.id, orgId, agentId, mailbox!.id, {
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
        db: t.db,
        pubsub: t.adapters.pubsub,
        mail: t.adapters.mail,
        keyWrappers: [t.adapters.keyWrapper],
      },
      signed.id,
      orgId,
      {
        agentId,
        prompt: "Read urgent mail",
        target: { type: "dm" },
        trigger: { type: "email", accountId: mailbox!.id, folder: "INBOX" },
      },
    );
    await t.db.update(schema.mailWatches).set({ cursor: "500" }).where(eq(schema.mailWatches.routineId, routine.id));

    const pushBody = JSON.stringify({
      message: {
        data: Buffer.from(JSON.stringify({ emailAddress: "inbox@acme.com", historyId: "510" })).toString("base64"),
      },
    });
    const postWebhook = (auth?: string) =>
      t.app.request("/api/webhooks/google/gmail", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(auth ? { authorization: auth } : {}),
        },
        body: pushBody,
      });

    // Reject missing / expired / wrong-issuer / wrong-audience / tampered tokens.
    expect((await postWebhook()).status).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect(
      (
        await postWebhook(
          `Bearer ${signer.signJwt({ iss: "https://accounts.google.com", aud: audience, exp: now - 120 })}`,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await postWebhook(
          `Bearer ${signer.signJwt({ iss: "https://evil.example.com", aud: audience, exp: now + 300 })}`,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await postWebhook(
          `Bearer ${signer.signJwt({ iss: "https://accounts.google.com", aud: "https://wrong.example.com", exp: now + 300 })}`,
        )
      ).status,
    ).toBe(401);
    const validJwt = signer.signJwt({
      iss: "https://accounts.google.com",
      aud: audience,
      email: "gmail-push@example.iam.gserviceaccount.com",
      exp: now + 300,
    });
    const tamperedJwt = `${validJwt.slice(0, -4)}AAAA`;
    expect((await postWebhook(`Bearer ${tamperedJwt}`)).status).toBe(401);

    // Valid token triggers delta poll and returns 202 with checked=1, fired=1.
    const okRes = await postWebhook(`Bearer ${validJwt}`);
    expect(okRes.status).toBe(202);
    expect(await okRes.json()).toEqual({ ok: true, checked: 1, fired: 1 });

    const [updatedWatch] = await t.db
      .select()
      .from(schema.mailWatches)
      .where(eq(schema.mailWatches.routineId, routine.id));
    expect(updatedWatch?.cursor).toBe("510");
  });
});
