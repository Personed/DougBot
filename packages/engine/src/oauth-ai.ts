import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { KeyWrapper } from "@talos/adapters";
import type { Database } from "@talos/db";
import { type CredentialSummary, createCredential, updateCredentialSecret } from "./credentials";
import { NotFoundError, ValidationError } from "./errors";
import { requirePermission } from "./organizations";

export const OAUTH_AI_PROVIDERS = ["chatgpt", "github"] as const;
export type OAuthAiProvider = (typeof OAUTH_AI_PROVIDERS)[number];

/** Public OAuth Device Flow endpoints for ChatGPT (OpenAI Codex) and GitHub (Models / Copilot). */
const CHATGPT_DEVICE_USERCODE_URL = "https://auth.openai.com/api/accounts/deviceauth/usercode";
const CHATGPT_DEVICE_TOKEN_URL = "https://auth.openai.com/api/accounts/deviceauth/token";
const CHATGPT_OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
const CHATGPT_VERIFICATION_URI = "https://auth.openai.com/codex/device";
const CHATGPT_DEFAULT_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CHATGPT_REDIRECT_URI = "https://auth.openai.com/deviceauth/callback";

const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
const GITHUB_OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_DEFAULT_VERIFICATION_URI = "https://github.com/login/device";
const GITHUB_DEFAULT_CLIENT_ID = "Iv1.b507a08c87ecfe98";

export const CHATGPT_OAUTH_SECRET_PREFIX = "talos-oauth-v1:";
const CHATGPT_REFRESH_LEEWAY_MS = 5 * 60_000;

export interface ChatGptOAuthSecret {
  kind: "chatgpt_oauth";
  accessToken: string;
  refreshToken?: string;
  accountId?: string;
  expiresAt?: number;
}

export function encodeChatGptOAuthSecret(secret: ChatGptOAuthSecret): string {
  return `${CHATGPT_OAUTH_SECRET_PREFIX}${JSON.stringify(secret)}`;
}

export function parseChatGptOAuthSecret(raw: string): ChatGptOAuthSecret | null {
  if (!raw.startsWith(CHATGPT_OAUTH_SECRET_PREFIX)) return null;
  try {
    const parsed = JSON.parse(raw.slice(CHATGPT_OAUTH_SECRET_PREFIX.length)) as Partial<ChatGptOAuthSecret>;
    if (parsed.kind !== "chatgpt_oauth" || typeof parsed.accessToken !== "string" || !parsed.accessToken) return null;
    return {
      kind: "chatgpt_oauth",
      accessToken: parsed.accessToken,
      ...(typeof parsed.refreshToken === "string" && parsed.refreshToken ? { refreshToken: parsed.refreshToken } : {}),
      ...(typeof parsed.accountId === "string" && parsed.accountId ? { accountId: parsed.accountId } : {}),
      ...(typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt)
        ? { expiresAt: parsed.expiresAt }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Extracts `chatgpt_account_id` from an OpenAI OAuth JWT (`id_token` or `access_token`). */
export function extractChatGptAccountId(token: string | undefined): string | undefined {
  if (!token) return undefined;
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
    const auth = payload["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
    const direct = auth?.chatgpt_account_id ?? payload.chatgpt_account_id;
    return typeof direct === "string" && direct.trim() ? direct.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Unwraps a stored ChatGPT OAuth credential for a Model Gateway call and refreshes it
 * automatically using its sealed `refreshToken` when close to expiration.
 */
export async function resolveChatGptOAuthAccessToken(
  db: Database,
  keyWrapper: KeyWrapper,
  orgId: string,
  credentialId: string | null,
  rawSecret: string,
  options: OAuthAiOptions = {},
): Promise<{ accessToken: string; accountId?: string }> {
  const parsed = parseChatGptOAuthSecret(rawSecret);
  if (!parsed) {
    return { accessToken: rawSecret, accountId: extractChatGptAccountId(rawSecret) };
  }
  const nowMs = (options.now ?? Date.now)();
  const needsRefresh =
    Boolean(parsed.refreshToken) &&
    typeof parsed.expiresAt === "number" &&
    parsed.expiresAt - CHATGPT_REFRESH_LEEWAY_MS <= nowMs;
  if (!needsRefresh || !parsed.refreshToken) {
    return { accessToken: parsed.accessToken, accountId: parsed.accountId };
  }
  const http = options.fetch ?? globalThis.fetch;
  const clientId = options.chatgptClientId || CHATGPT_DEFAULT_CLIENT_ID;
  const res = await http(CHATGPT_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: parsed.refreshToken,
    }).toString(),
  });
  if (!res.ok) {
    return { accessToken: parsed.accessToken, accountId: parsed.accountId };
  }
  const refreshed = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    expires_in?: number;
  };
  if (!refreshed.access_token) {
    return { accessToken: parsed.accessToken, accountId: parsed.accountId };
  }
  const accountId =
    extractChatGptAccountId(refreshed.id_token) ?? extractChatGptAccountId(refreshed.access_token) ?? parsed.accountId;
  const next: ChatGptOAuthSecret = {
    kind: "chatgpt_oauth",
    accessToken: refreshed.access_token,
    refreshToken: refreshed.refresh_token || parsed.refreshToken,
    ...(accountId ? { accountId } : {}),
    ...(typeof refreshed.expires_in === "number" && refreshed.expires_in > 0
      ? { expiresAt: nowMs + refreshed.expires_in * 1000 }
      : {}),
  };
  if (credentialId) {
    await updateCredentialSecret(db, keyWrapper, orgId, credentialId, encodeChatGptOAuthSecret(next));
  }
  return { accessToken: next.accessToken, accountId: next.accountId };
}

export interface OAuthDeviceStartResult {
  sessionId: string;
  provider: OAuthAiProvider;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface OAuthDevicePollResult {
  status: "pending" | "slow_down" | "expired" | "denied" | "connected";
  credential?: CredentialSummary;
  error?: string;
}

export interface OAuthAiOptions {
  fetch?: typeof fetch;
  githubClientId?: string;
  chatgptClientId?: string;
  now?: () => number;
}

interface PendingDeviceSession {
  id: string;
  orgId: string;
  userId: string;
  provider: OAuthAiProvider;
  clientId: string;
  deviceCode: string;
  userCode: string;
  codeVerifier?: string;
  expiresAt: number;
}

const pendingSessions = new Map<string, PendingDeviceSession>();

function pruneExpired(nowMs: number) {
  for (const [id, session] of pendingSessions) {
    if (session.expiresAt <= nowMs) pendingSessions.delete(id);
  }
}

function makePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/**
 * Starts a server-side OAuth Device Flow for ChatGPT or GitHub.
 * The device_code and PKCE verifier stay server-side; only the user_code and verification URL go to the client.
 */
export async function startAiOAuthDeviceFlow(
  db: Database,
  userId: string,
  orgId: string,
  provider: OAuthAiProvider,
  options: OAuthAiOptions = {},
): Promise<OAuthDeviceStartResult> {
  await requirePermission(db, userId, orgId, "manage_credentials");
  const http = options.fetch ?? globalThis.fetch;
  const nowMs = (options.now ?? Date.now)();
  pruneExpired(nowMs);

  if (provider === "chatgpt") {
    const clientId = options.chatgptClientId || CHATGPT_DEFAULT_CLIENT_ID;
    const pkce = makePkce();
    const res = await http(CHATGPT_DEVICE_USERCODE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
      }),
    });
    if (!res.ok) {
      throw new ValidationError(`ChatGPT OAuth device start failed (${res.status})`);
    }
    const data = (await res.json()) as {
      device_auth_id?: string;
      user_code?: string;
      verification_uri?: string;
      interval?: number | string;
      expires_in?: number | string;
    };
    const deviceCode = data.device_auth_id?.trim();
    const userCode = data.user_code?.trim();
    if (!deviceCode || !userCode) {
      throw new ValidationError("ChatGPT OAuth returned an incomplete device code response");
    }
    const expiresIn = Math.max(60, Number(data.expires_in) || 900);
    const interval = Math.max(3, Number(data.interval) || 5);
    const sessionId = randomUUID();
    pendingSessions.set(sessionId, {
      id: sessionId,
      orgId,
      userId,
      provider,
      clientId,
      deviceCode,
      userCode,
      codeVerifier: pkce.verifier,
      expiresAt: nowMs + expiresIn * 1000,
    });
    return {
      sessionId,
      provider,
      userCode,
      verificationUri: data.verification_uri || CHATGPT_VERIFICATION_URI,
      expiresIn,
      interval,
    };
  }

  // GitHub OAuth Device Flow (RFC 8628)
  const clientId = options.githubClientId || GITHUB_DEFAULT_CLIENT_ID;
  const res = await http(GITHUB_DEVICE_CODE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      client_id: clientId,
      scope: "read:user",
    }).toString(),
  });
  if (!res.ok) {
    throw new ValidationError(`GitHub OAuth device start failed (${res.status})`);
  }
  const data = (await res.json()) as {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
    error_description?: string;
  };
  if (data.error || !data.device_code || !data.user_code) {
    throw new ValidationError(data.error_description || data.error || "GitHub OAuth device start failed");
  }
  const expiresIn = Math.max(60, Number(data.expires_in) || 900);
  const interval = Math.max(5, Number(data.interval) || 5);
  const sessionId = randomUUID();
  pendingSessions.set(sessionId, {
    id: sessionId,
    orgId,
    userId,
    provider,
    clientId,
    deviceCode: data.device_code,
    userCode: data.user_code,
    expiresAt: nowMs + expiresIn * 1000,
  });
  return {
    sessionId,
    provider,
    userCode: data.user_code,
    verificationUri: data.verification_uri || GITHUB_DEFAULT_VERIFICATION_URI,
    expiresIn,
    interval,
  };
}

/**
 * Polls a pending OAuth Device Flow session. On authorization, seals and stores the OAuth access token
 * encrypted in `provider_credentials` and returns only the redacted `CredentialSummary` (never the token).
 */
export async function pollAiOAuthDeviceFlow(
  db: Database,
  keyWrapper: KeyWrapper,
  userId: string,
  orgId: string,
  provider: OAuthAiProvider,
  input: { sessionId: string; label?: string; makeDefault?: boolean },
  options: OAuthAiOptions = {},
): Promise<OAuthDevicePollResult> {
  await requirePermission(db, userId, orgId, "manage_credentials");
  const http = options.fetch ?? globalThis.fetch;
  const nowMs = (options.now ?? Date.now)();
  pruneExpired(nowMs);

  const session = pendingSessions.get(input.sessionId);
  if (!session || session.orgId !== orgId || session.userId !== userId || session.provider !== provider) {
    throw new NotFoundError("OAuth device session not found or expired");
  }
  if (session.expiresAt <= nowMs) {
    pendingSessions.delete(session.id);
    return { status: "expired" };
  }

  let accessToken: string | undefined;
  let refreshToken: string | undefined;
  let idToken: string | undefined;
  let expiresInSec: number | undefined;

  if (provider === "chatgpt") {
    const pollRes = await http(CHATGPT_DEVICE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        device_auth_id: session.deviceCode,
        user_code: session.userCode,
      }),
    });
    if (pollRes.status === 403 || pollRes.status === 404) {
      return { status: "pending" };
    }
    if (pollRes.status === 429) {
      return { status: "slow_down" };
    }
    if (!pollRes.ok) {
      const errBody = (await pollRes.json().catch(() => ({}))) as { error?: string };
      if (errBody.error === "authorization_pending") return { status: "pending" };
      if (errBody.error === "slow_down") return { status: "slow_down" };
      if (errBody.error === "expired_token") {
        pendingSessions.delete(session.id);
        return { status: "expired" };
      }
      pendingSessions.delete(session.id);
      return { status: "denied", error: errBody.error || `HTTP ${pollRes.status}` };
    }
    const pollData = (await pollRes.json()) as {
      authorization_code?: string;
      code_verifier?: string;
      access_token?: string;
      refresh_token?: string;
      id_token?: string;
      expires_in?: number;
    };
    if (pollData.access_token) {
      accessToken = pollData.access_token;
      refreshToken = pollData.refresh_token;
      idToken = pollData.id_token;
      expiresInSec = pollData.expires_in;
    } else if (pollData.authorization_code) {
      const tokenRes = await http(CHATGPT_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: pollData.authorization_code,
          redirect_uri: CHATGPT_REDIRECT_URI,
          client_id: session.clientId,
          code_verifier: pollData.code_verifier || session.codeVerifier || "",
        }).toString(),
      });
      if (!tokenRes.ok) {
        pendingSessions.delete(session.id);
        return { status: "denied", error: `Token exchange failed (${tokenRes.status})` };
      }
      const tokenData = (await tokenRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        id_token?: string;
        expires_in?: number;
      };
      accessToken = tokenData.access_token;
      refreshToken = tokenData.refresh_token;
      idToken = tokenData.id_token;
      expiresInSec = tokenData.expires_in;
    } else {
      return { status: "pending" };
    }
  } else {
    const tokenRes = await http(GITHUB_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: session.clientId,
        device_code: session.deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }).toString(),
    });
    if (!tokenRes.ok) {
      return { status: "denied", error: `HTTP ${tokenRes.status}` };
    }
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (tokenData.error === "authorization_pending") return { status: "pending" };
    if (tokenData.error === "slow_down") return { status: "slow_down" };
    if (tokenData.error === "expired_token") {
      pendingSessions.delete(session.id);
      return { status: "expired" };
    }
    if (tokenData.error) {
      pendingSessions.delete(session.id);
      return { status: "denied", error: tokenData.error_description || tokenData.error };
    }
    accessToken = tokenData.access_token;
  }

  if (!accessToken) {
    return { status: "pending" };
  }

  pendingSessions.delete(session.id);

  const accountId =
    provider === "chatgpt" ? (extractChatGptAccountId(idToken) ?? extractChatGptAccountId(accessToken)) : undefined;
  const storedSecret =
    provider === "chatgpt"
      ? encodeChatGptOAuthSecret({
          kind: "chatgpt_oauth",
          accessToken,
          ...(refreshToken ? { refreshToken } : {}),
          ...(accountId ? { accountId } : {}),
          ...(typeof expiresInSec === "number" && expiresInSec > 0 ? { expiresAt: nowMs + expiresInSec * 1000 } : {}),
        })
      : accessToken;

  const credential = await createCredential(db, keyWrapper, userId, orgId, {
    provider: provider === "chatgpt" ? "chatgpt" : "github",
    label: input.label?.trim() || (provider === "chatgpt" ? "ChatGPT (OAuth)" : "GitHub (OAuth)"),
    apiKey: storedSecret,
    ...(accountId ? { workspaceId: accountId } : {}),
    makeDefault: input.makeDefault,
  });

  return { status: "connected", credential };
}

/** Test helper: clears all pending in-memory OAuth device sessions. */
export function clearPendingAiOAuthSessions() {
  pendingSessions.clear();
}
