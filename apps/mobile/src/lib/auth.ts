import { expoClient } from "@better-auth/expo/client";
import type { SignInProvider } from "@talos/client";
import { createAuthClient } from "better-auth/react";
import { getRandomBytes } from "expo-crypto";
import * as Linking from "expo-linking";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import i18n from "i18next";
import { Platform } from "react-native";
import { SCHEME } from "@/config";
import { placeKey, prefixOf } from "./server";
import { cookieTo, serverOf } from "./server-choice";
import { challengeOf, newVerifier } from "./sign-in-proof";

/**
 * Better Auth for the app (ADR 0035 §3): the session cookie lives in SecureStore (Expo plugin), social
 * sign-in goes through the system browser and comes back on `agenteschat://`. Every request says the app's
 * language in `Accept-Language`, as the web's does: an account made here keeps it, and its first emails come in it.
 */
const createClient = (server: string, storagePrefix: string) =>
  createAuthClient({
    baseURL: server,
    basePath: "/api/auth",
    fetchOptions: {
      headers: { "X-Agentes-Client": "mobile" },
      onRequest: (request) => {
        if (i18n.language) request.headers.set("accept-language", i18n.language);
      },
    },
    plugins: [expoClient({ scheme: SCHEME, storagePrefix, storage: SecureStore })],
  });

type AuthClient = ReturnType<typeof createClient>;

/**
 * One client per place (a server, or one of its accounts), each with its session under its own prefix (ADR 0154,
 * ADR 0183): every one stays signed in.
 */
const clients = new Map<string, AuthClient>();

/** A place's client (the current one's by default), talking to its server. */
export function authClient(place: string = placeKey()): AuthClient {
  let client = clients.get(place);
  if (!client) {
    client = createClient(serverOf(place), prefixOf(place));
    clients.set(place, client);
  }
  return client;
}

/**
 * Forgets the stored cookie and session without asking the server, for leaving a server nobody is signed in
 * to: the Expo plugin clears both as a sign-out starts, and this one's request is cancelled before it is sent.
 */
export async function forgetSession(place: string = placeKey()): Promise<void> {
  const cancelled = new AbortController();
  cancelled.abort();
  await authClient(place)
    .signOut({ fetchOptions: { signal: cancelled.signal } })
    .catch(() => {});
}

/**
 * Trades a one-time sign-in for a session (a connect link's token, the claim of an approved request): false when it
 * was refused (expired or already used) or never reached the server. The session arrives a moment after the answer.
 */
export async function signInOneTime(token: string, place: string = placeKey()): Promise<boolean> {
  const res = await authClient(place)
    .$fetch("/sign-in/one-time-token", { method: "POST", body: { token } })
    .catch(() => null);
  return Boolean(res && !res.error);
}

/**
 * A provider's sign-in through the system browser. The app keeps a verifier and sends its challenge with the request;
 * the browser comes back with a code in place of the session, and the two together get the session here. A link that
 * brings a code this app didn't ask for signs in nobody, and the code alone is worth nothing to whoever sees the link.
 * A server from before this sends the session in the link itself, as it always did, and has nothing to trade.
 */
export async function signInWithBrowser(
  request: {
    provider: SignInProvider;
    callbackURL: string;
    errorCallbackURL?: string;
    additionalData?: Record<string, unknown>;
  },
  place: string = placeKey(),
) {
  const client = authClient(place);
  const verifier = newVerifier(getRandomBytes);
  const res = await client.signIn.social({
    ...request,
    additionalData: { ...request.additionalData, challenge: challengeOf(verifier) },
  });
  if (res.error) return res;
  const redeemed = await client
    .$fetch<{ signedIn: boolean; error?: string }>("/phone/redeem", { method: "POST", body: { verifier } })
    .catch(() => null);
  // Refused at the provider's return (an account this server doesn't make): the server's code, which the Expo plugin
  // drops from the link, so the screen says why instead of "it didn't finish".
  const refused = redeemed?.data?.error;
  return refused ? { ...res, error: { status: 403, code: refused, message: "", statusText: "" } } : res;
}

/**
 * "Continue with Google" on a server with no Google client of its own, through TALOS's relay (docs/adr/
 * doug-0061-google-relay.md, addendum 2026-12-07). The system browser opens the server's relay start with this app's
 * challenge and a link back into it; the server leaves no session in that browser and comes back with a one-time code
 * (`phone_code`), traded here with the verifier as `signInWithBrowser`'s is. The answer's cookie is the session, kept
 * by the Expo plugin as any other. `access`: an early-access link's token, for the sign-up it opens.
 */
export async function signInWithGoogleRelay(
  request: { callbackURL: string; access?: string },
  place: string = placeKey(),
): Promise<{ error: { status: number; code: string; message: string; statusText: string } | null }> {
  const verifier = newVerifier(getRandomBytes);
  const back = request.callbackURL.startsWith("/") ? Linking.createURL(request.callbackURL) : request.callbackURL;
  const params = new URLSearchParams({ redirect: back, challenge: challengeOf(verifier) });
  if (request.access) params.set("access", request.access);
  // As the Expo plugin does before its own: a sheet left open on Android takes the next one's answer.
  if (Platform.OS === "android") {
    try {
      WebBrowser.dismissAuthSession();
    } catch {}
  }
  const start = `${serverOf(place)}/api/auth/google-relay/start?${params}`;
  const opened = await WebBrowser.openAuthSessionAsync(start, back);
  // Closed before the end: nothing to trade, the screen says the sign-in didn't finish.
  const code = opened.type === "success" ? new URL(opened.url).searchParams.get("phone_code") : null;
  if (!code) return { error: null };
  const redeemed = await authClient(place)
    .$fetch<{ signedIn: boolean; error?: string }>("/phone/redeem", { method: "POST", body: { verifier, code } })
    .catch(() => null);
  const refused = redeemed?.data?.error;
  return { error: refused ? { status: 403, code: refused, message: "", statusText: "" } : null };
}

const cookies = new Map<string, string>();

/** A server's session cookie (the current one's by default), read fresh from SecureStore and kept for the synchronous callers. */
export async function readCookie(place: string = placeKey()): Promise<string> {
  let cookie = "";
  try {
    cookie = await authClient(place).getCookie();
  } catch {
    cookie = "";
  }
  cookies.set(place, cookie);
  return cookie;
}

/** The last cookie read for a server (the WebSocket factory is synchronous). */
export const lastCookie = (place: string = placeKey()) => cookies.get(place) ?? "";

/** Headers every app request carries (ADR 0035 §3: no `Origin`, the app header and the cookie). */
export function appHeaders(currentCookie: string): Record<string, string> {
  const headers: Record<string, string> = { "X-Agentes-Client": "mobile" };
  if (currentCookie) headers.Cookie = currentCookie;
  return headers;
}

/**
 * `fetch` with a server's session (the current one's by default): the cookie goes in a header and
 * `credentials: "omit"`, so the platform's own cookie jar never interferes (Better Auth's Expo guide). A session
 * only goes to its own server: an address anywhere else is fetched without it.
 */
export async function authedFetch(
  input: string,
  init: RequestInit = {},
  place: string = placeKey(),
): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookie = cookieTo(input, serverOf(place), await readCookie(place));
  for (const [name, value] of Object.entries(appHeaders(cookie))) headers.set(name, value);
  return fetch(input, { ...init, headers, credentials: "omit" });
}
