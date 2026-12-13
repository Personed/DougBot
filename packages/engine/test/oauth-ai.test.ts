import { afterEach, describe, expect, it } from "bun:test";
import { createChatGptOAuthProvider, MODEL_CATALOG, PROVIDERS } from "@talos/providers";
import {
  clearPendingAiOAuthSessions,
  decryptCredential,
  extractChatGptAccountId,
  listCredentials,
  parseChatGptOAuthSecret,
  pollAiOAuthDeviceFlow,
  resolveChatGptOAuthAccessToken,
  startAiOAuthDeviceFlow,
} from "../src/index";
import { type Fixture, setup } from "./fixtures";

describe("AI provider OAuth Device Flow (ChatGPT & GitHub)", () => {
  let f: Fixture | undefined;

  afterEach(async () => {
    clearPendingAiOAuthSessions();
    await f?.close();
    f = undefined;
  });

  it("completes GitHub OAuth device flow and stores encrypted credential without exposing token", async () => {
    f = await setup();
    let pollCount = 0;
    const mockFetch = (async (url: string | URL) => {
      const target = String(url);
      if (target.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "gh-dev-code-123",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 900,
            interval: 5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (target.includes("github.com/login/oauth/access_token")) {
        pollCount++;
        if (pollCount === 1) {
          return new Response(JSON.stringify({ error: "authorization_pending" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ access_token: "gho_secret_oauth_token_999", token_type: "bearer" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const started = await startAiOAuthDeviceFlow(f.db, f.owner.id, f.org.id, "github", { fetch: mockFetch });
    expect(started.provider).toBe("github");
    expect(started.userCode).toBe("ABCD-1234");
    expect(started.verificationUri).toBe("https://github.com/login/device");

    const pending = await pollAiOAuthDeviceFlow(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      "github",
      { sessionId: started.sessionId },
      { fetch: mockFetch },
    );
    expect(pending.status).toBe("pending");
    expect(pending.credential).toBeUndefined();

    const connected = await pollAiOAuthDeviceFlow(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      "github",
      { sessionId: started.sessionId },
      { fetch: mockFetch },
    );
    expect(connected.status).toBe("connected");
    expect(connected.credential?.provider).toBe("github");
    expect(connected.credential?.label).toBe("GitHub (OAuth)");
    expect(JSON.stringify(connected)).not.toContain("gho_secret_oauth_token_999");

    const stored = await listCredentials(f.db, f.owner.id, f.org.id);
    expect(stored.some((c) => c.provider === "github" && c.label === "GitHub (OAuth)")).toBe(true);
  });

  it("completes ChatGPT OAuth device flow with PKCE, seals refresh token, extracts account id, and auto-refreshes", async () => {
    f = await setup();
    const fakeJwtPayload = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_chatgpt_plus_99" } }),
    ).toString("base64url");
    const fakeIdToken = `hdr.${fakeJwtPayload}.sig`;
    let pollCount = 0;
    let nowMs = 10_000_000;
    let refreshCalls = 0;
    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.includes("deviceauth/usercode")) {
        return new Response(
          JSON.stringify({
            device_auth_id: "oai-dev-auth-1",
            user_code: "CHAT-9876",
            verification_uri: "https://auth.openai.com/codex/device",
            expires_in: 900,
            interval: 5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (target.includes("deviceauth/token")) {
        pollCount++;
        if (pollCount === 1) {
          return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 403 });
        }
        return new Response(
          JSON.stringify({
            authorization_code: "oai-auth-code-xyz",
            code_verifier: "server-verifier",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (target.includes("auth.openai.com/oauth/token")) {
        const body = String(init?.body ?? "");
        if (body.includes("grant_type=refresh_token")) {
          refreshCalls++;
          return new Response(
            JSON.stringify({
              access_token: "chatgpt_refreshed_access_token_999",
              refresh_token: "chatgpt_rotated_refresh_token_111",
              id_token: fakeIdToken,
              expires_in: 3600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: "chatgpt_secret_access_token_777",
            refresh_token: "chatgpt_secret_refresh_token_888",
            id_token: fakeIdToken,
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const started = await startAiOAuthDeviceFlow(f.db, f.owner.id, f.org.id, "chatgpt", {
      fetch: mockFetch,
      now: () => nowMs,
    });
    expect(started.provider).toBe("chatgpt");
    expect(started.userCode).toBe("CHAT-9876");

    const pending = await pollAiOAuthDeviceFlow(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      "chatgpt",
      { sessionId: started.sessionId },
      { fetch: mockFetch, now: () => nowMs },
    );
    expect(pending.status).toBe("pending");

    const connected = await pollAiOAuthDeviceFlow(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      "chatgpt",
      { sessionId: started.sessionId },
      { fetch: mockFetch, now: () => nowMs },
    );
    expect(connected.status).toBe("connected");
    expect(connected.credential?.provider).toBe("chatgpt");
    expect(connected.credential?.label).toBe("ChatGPT (OAuth)");
    expect(JSON.stringify(connected)).not.toContain("chatgpt_secret_access_token_777");
    expect(JSON.stringify(connected)).not.toContain("chatgpt_secret_refresh_token_888");
    expect(extractChatGptAccountId(fakeIdToken)).toBe("acct_chatgpt_plus_99");

    // Verify ChatGPT subscription provider + models are registered for the Model Gateway.
    expect(PROVIDERS.chatgpt.baseURL).toBe("https://chatgpt.com/backend-api/codex");
    expect(MODEL_CATALOG["chatgpt/gpt-5.4"]?.provider).toBe("chatgpt");
    expect(createChatGptOAuthProvider().id).toBe("chatgpt");

    // Decrypting sealed credential unwraps the token without refreshing while fresh.
    const credId = connected.credential?.id ?? "";
    const decrypted = await decryptCredential(f.db, [f.keyWrapper], f.org.id, credId);
    expect(decrypted?.provider).toBe("chatgpt");
    expect(decrypted?.workspaceId).toBe("acct_chatgpt_plus_99");
    const fresh = await resolveChatGptOAuthAccessToken(f.db, f.keyWrapper, f.org.id, credId, decrypted?.apiKey ?? "", {
      fetch: mockFetch,
      now: () => nowMs,
    });
    expect(fresh).toEqual({ accessToken: "chatgpt_secret_access_token_777", accountId: "acct_chatgpt_plus_99" });
    expect(refreshCalls).toBe(0);

    // Advance past expiry -> automatically refreshes via refresh_token and re-seals rotated secret in DB.
    nowMs += 3500 * 1000;
    const refreshed = await resolveChatGptOAuthAccessToken(
      f.db,
      f.keyWrapper,
      f.org.id,
      credId,
      decrypted?.apiKey ?? "",
      { fetch: mockFetch, now: () => nowMs },
    );
    expect(refreshCalls).toBe(1);
    expect(refreshed).toEqual({ accessToken: "chatgpt_refreshed_access_token_999", accountId: "acct_chatgpt_plus_99" });

    const reloaded = await decryptCredential(f.db, [f.keyWrapper], f.org.id, credId);
    const parsed = parseChatGptOAuthSecret(reloaded?.apiKey ?? "");
    expect(parsed?.accessToken).toBe("chatgpt_refreshed_access_token_999");
    expect(parsed?.refreshToken).toBe("chatgpt_rotated_refresh_token_111");
  });

  it("handles denied and expired OAuth device sessions cleanly", async () => {
    f = await setup();
    let nowMs = 1_000_000;
    const mockFetch = (async (url: string | URL) => {
      const target = String(url);
      if (target.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "gh-dev-code-exp",
            user_code: "EXP-0001",
            verification_uri: "https://github.com/login/device",
            expires_in: 60,
            interval: 5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "access_denied" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const started = await startAiOAuthDeviceFlow(f.db, f.owner.id, f.org.id, "github", {
      fetch: mockFetch,
      now: () => nowMs,
    });
    const denied = await pollAiOAuthDeviceFlow(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      "github",
      { sessionId: started.sessionId },
      { fetch: mockFetch, now: () => nowMs },
    );
    expect(denied.status).toBe("denied");

    const started2 = await startAiOAuthDeviceFlow(f.db, f.owner.id, f.org.id, "github", {
      fetch: mockFetch,
      now: () => nowMs,
    });
    nowMs += 120_000;
    await expect(
      pollAiOAuthDeviceFlow(
        f.db,
        f.keyWrapper,
        f.owner.id,
        f.org.id,
        "github",
        { sessionId: started2.sessionId },
        { fetch: mockFetch, now: () => nowMs },
      ),
    ).rejects.toThrow();
  });
});
