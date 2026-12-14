import { ApiError, NetworkError } from "../api/http";

/**
 * What the proxy in front answers while the server restarts, is down or too slow: Caddy's 502, 503 and 504, and
 * Cloudflare's 520 to 527 and 530 (as apps/web/public/unavailable.html reads them). The server's own errors carry a
 * code of theirs (its 503 for a computer's error does).
 */
const UNREACHABLE = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]);

/** No answer from the server itself, only from the proxy in front of it: it may be back in a moment. */
export const serverUnreachable = (error: unknown) =>
  error instanceof ApiError && UNREACHABLE.has(error.status) && error.code === `http_${error.status}`;

/**
 * A message that failed to go out with no answer at all (`fetch` throws a `TypeError`: no network), or only the
 * proxy's while the server restarts: it waits for the connection instead of failing. The server refusing it, or a
 * bug, fails it.
 */
export const sendWaits = (error: unknown) => error instanceof TypeError || serverUnreachable(error);

/**
 * `promise`, or a `NetworkError` once `ms` pass with no answer: a request a dead connection holds (after a sleep, a
 * proxy that went quiet) never settles on its own, and what waits on it would wait forever.
 */
export function answerWithin<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NetworkError(new Error(`no answer in ${ms} ms`))), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** No answer from the server: none at all (`NetworkError`), or only the proxy's while it restarts or is down. */
export const noAnswer = (error: unknown) => error instanceof NetworkError || serverUnreachable(error);

/** The server knows no session for this request (401): only signing in again helps. */
export const sessionEnded = (error: unknown) => error instanceof ApiError && error.status === 401;

/** What the request named isn't there anymore (deleted, archived, or never this person's to see): trying again won't help. */
export const isGone = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 410);

/** Provider refused sign-in because an email/password account already exists under the same address. */
export const ACCOUNT_NOT_LINKED = "account_not_linked";

/** Server error code when an early-access token belongs to a different email address. */
export const EARLY_ACCESS_OTHER_EMAIL = "EARLY_ACCESS_OTHER_EMAIL";

/** Why the server refused a message of mine, kept on its failed row (`Message.sendFailure`). */
export interface SendFailure {
  status: number;
  code: string;
  message: string;
  params?: Record<string, unknown>;
}

/** What to keep of a failed send, to say why on its row later: the server's refusal, or nothing for any other failure. */
export const sendFailureOf = (error: unknown): SendFailure | undefined =>
  error instanceof ApiError
    ? {
        status: error.status,
        code: error.code,
        message: error.message,
        ...(error.params ? { params: error.params } : {}),
      }
    : undefined;
