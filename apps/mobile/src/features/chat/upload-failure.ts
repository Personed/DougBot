import { ApiError } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import type { TFunction } from "i18next";

/**
 * Why a conversation's file didn't go, as the toast's second line: the server's refusal in the person's words with its
 * status and code, or the phone's own error before anything left (a file it couldn't read, a form it couldn't build).
 * A plain "couldn't send" hid both, and a failure on one build could not be told from a refusal on the server.
 */
export function uploadFailureDetail(t: TFunction, error: unknown, locale?: string): string {
  if (error instanceof ApiError) {
    const said = errorText(t, error, locale);
    const tag = [error.status || null, error.code || null].filter(Boolean).join(" · ");
    return tag ? `${said} (${tag})` : said;
  }
  const own = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  return own.trim().slice(0, 200) || errorText(t, error, locale);
}
