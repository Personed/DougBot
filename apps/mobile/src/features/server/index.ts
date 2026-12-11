import { isTailnet, needsHttps, type ServerProblem } from "@talos/client/lib/server";
import type { TFunction } from "i18next";
import { signOutOf } from "@/features/account";
import { signInOneTime } from "@/lib/auth";
import { ALLOW_HTTP, newAccountPlace, orgValueName, placeKey, setServer, signedInServers } from "@/lib/server";
import { followConnect } from "@/lib/server-choice";
import { writeValue } from "@/lib/storage";
import { router } from "@/ui/navigation";

/** Why a server can't be used, in the person's words (each takes `{ host }`). */
export const PROBLEM_TEXT: Record<ServerProblem, string> = {
  unreachable: "mobile.auth.server.unreachable",
  certificate: "mobile.auth.server.certificate",
  "not-agentes": "mobile.auth.server.notAgentes",
  "server-too-old": "mobile.auth.server.serverTooOld",
  "app-too-old": "mobile.auth.server.appTooOld",
};

/**
 * The text for a server that can't be used: Tailscale's own advice only on a tailnet (`isTailnet`, the
 * web's test for its Tailscale step), the plain one anywhere else. `server` is the full address.
 */
export const problemText = (problem: ServerProblem, server: string): string =>
  problem === "unreachable" && isTailnet(server) ? "mobile.auth.server.unreachableTailscale" : PROBLEM_TEXT[problem];

/** Why a typed address isn't taken at all: plain http says the phone needs https, anything else to check it. */
export function addressProblem(t: TFunction, address: string): string {
  const host = needsHttps(address, { allowHttp: ALLOW_HTTP });
  return host ? t("mobile.auth.server.needsHttps", { host }) : t("mobile.auth.server.invalid");
}

/**
 * Moves the app to `target.server` (ADR 0154: every other server stays signed in, each with its own session), and
 * signs in there with the one-time token from the web app's QR code, when there is one: a token on a server someone
 * is signed in to replaces them there, once the server accepted it (`followConnect`). False when the token was
 * refused (expired or already used): nothing changed.
 */
export const connectToServer = (target: { server: string; token?: string }) =>
  followConnect(target, placeKey(), signedInServers(), {
    signIn: signInOneTime,
    spare: newAccountPlace,
    signOutOf,
    move: setServer,
  });

/**
 * Opens a workspace, in this place or another one signed in to (another server, ADR 0154, or another account on one,
 * ADR 0183): remembered as that place's workspace, the screens of this one closed, then the app moves there. Nothing
 * signs out.
 */
export async function openWorkspace(server: string, orgId: string | null) {
  if (orgId) await writeValue(orgValueName(server), orgId);
  if (server === placeKey()) return;
  let closing = false;
  try {
    if (router.canDismiss()) {
      router.dismissTo("/");
      closing = true;
    }
  } catch {
    // Nothing pushed.
  }
  // The app's tree remounts for the new server: doing it while a sheet or a pushed screen is still closing leaves the
  // native stack half drawn (a bare header over an empty screen), so the close finishes first.
  if (closing) await new Promise((done) => setTimeout(done, 450));
  await setServer(server);
}

/**
 * One more account on `server`, beside whoever is signed in there (ADR 0183): the app moves to a place of its own
 * with nobody in it, so its sign-in shows, with the way back to the account before. Nothing signs out.
 */
export const addAccount = (server: string) => openWorkspace(newAccountPlace(server), null);
