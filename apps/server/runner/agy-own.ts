import { lstatSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGY_SIGN_IN_FILE, type AgySignIn, agySignInFrom, agySignInOf, placeAgySignIn } from "./agy-home";
import { readSmallJson } from "./json-file";
import { execFile } from "./spawn";

/**
 * The computer's own Gemini sign-in, for the agents of whoever connected the computer (ADR 0143, addendum 2026-12-07).
 *
 * The Antigravity CLI keeps the sign-in made at the computer's terminal in the user's keychain on macOS (service
 * `gemini`, account `antigravity`, as `go-keyring-base64:` and the same JSON its sign-in file holds) and in
 * `~/.gemini/antigravity-cli/antigravity-oauth-token` on Linux. A turn never runs in the user's own `~/.gemini`: every
 * turn writes its settings and our MCP server there, which would overwrite the person's. So the runner copies that
 * sign-in into a home of its own (`ownAgyHome`), where the turn reads it from the file (`AGY_FILE_TOKEN_ENV`) and the
 * CLI refreshes its copy there. Google's refresh answers carry no new refresh token, so the copy and the person's own
 * sign-in both keep working. Windows' Credential Manager is not read: there the computer's own sign-in stays refused.
 */

/** The keychain item the Antigravity CLI keeps its sign-in in on macOS (`agy` 1.5.x, read 2026-12-07). */
export const AGY_KEYCHAIN = { service: "gemini", account: "antigravity" } as const;
/** go-keyring's prefix for a value it stored as base64. */
const KEYRING_BASE64 = "go-keyring-base64:";
const KEYCHAIN_TIMEOUT_MS = 10_000;
const MAX_KEYCHAIN_CHARS = 64_000;

/** Where the copy of the computer's own Gemini sign-in lives: the CLI's whole `HOME` for those turns. */
export const ownAgyHome = (runnerHome: string) => path.join(runnerHome, "own", "antigravity");

/** The id a turn on the computer's own sign-in keeps its chats under (an account id never has this shape). */
export const OWN_AGY_ACCOUNT = "own";

/** Reads a keychain item's secret; null when there is none, or it couldn't be read. */
export type ReadKeychain = (service: string, account: string) => Promise<string | null>;

const readMacKeychain: ReadKeychain = (service, account) =>
  new Promise((resolve) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", service, "-a", account, "-w"],
      { timeout: KEYCHAIN_TIMEOUT_MS, maxBuffer: MAX_KEYCHAIN_CHARS * 2, encoding: "utf8" },
      (err, stdout) => resolve(err ? null : String(stdout).trim() || null),
    );
  });

/**
 * The sign-in a keychain value holds (`go-keyring-base64:` and the CLI's sign-in JSON, or that JSON as is). Only a
 * personal Google account (`auth_method` `consumer`): a Gemini Enterprise seat also needs its Google Cloud project,
 * which the keychain doesn't hold, so it stays an account of its own.
 */
export function agySignInFromKeychain(value: string | null): AgySignIn | null {
  if (!value || value.length > MAX_KEYCHAIN_CHARS) return null;
  let auth: unknown;
  try {
    const text = value.startsWith(KEYRING_BASE64)
      ? Buffer.from(value.slice(KEYRING_BASE64.length), "base64").toString("utf8")
      : value;
    auth = JSON.parse(text);
  } catch {
    return null;
  }
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return null;
  const a = auth as Record<string, unknown>;
  const token = a.token as Record<string, unknown> | undefined;
  if (a.auth_method !== "consumer" || !token || typeof token.refresh_token !== "string" || !token.refresh_token) {
    return null;
  }
  return agySignInFrom({ auth: a, type: "oauth-personal" });
}

/** The computer's own Gemini sign-in, as a copy can take it; null where there is none or it can't be read. */
export async function ownAgySignIn(
  opts: { platform?: NodeJS.Platform; home?: string; readKeychain?: ReadKeychain } = {},
): Promise<AgySignIn | null> {
  const platform = opts.platform ?? process.platform;
  if (platform === "darwin") {
    return agySignInFromKeychain(
      await (opts.readKeychain ?? readMacKeychain)(AGY_KEYCHAIN.service, AGY_KEYCHAIN.account),
    );
  }
  if (platform === "linux") return agySignInOf(opts.home ?? os.homedir());
  return null;
}

/** When a sign-in's token expires (ms), or 0 when it doesn't say. */
function expiryOf(auth: unknown): number {
  const token = auth && typeof auth === "object" ? (auth as Record<string, unknown>).token : undefined;
  const expiry = token && typeof token === "object" ? (token as Record<string, unknown>).expiry : undefined;
  const at = typeof expiry === "string" ? Date.parse(expiry) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
}

/**
 * The copy of the computer's own Gemini sign-in in `home`, placed for a turn. The copy there stays when it was
 * refreshed after the computer's (its token lasts longer): the CLI there refreshed it itself. A different Google
 * account at the terminal replaces it.
 */
export function placeOwnAgySignIn(home: string, signIn: AgySignIn): void {
  const file = path.join(home, AGY_SIGN_IN_FILE);
  let kept: Record<string, unknown> | null = null;
  try {
    if (lstatSync(file).isFile()) kept = readSmallJson(file, MAX_KEYCHAIN_CHARS) as Record<string, unknown> | null;
  } catch {
    kept = null;
  }
  const same = kept && kept.id_token_email === signIn.auth.id_token_email;
  if (same && expiryOf(kept) > expiryOf(signIn.auth)) return;
  placeAgySignIn(home, signIn);
}
