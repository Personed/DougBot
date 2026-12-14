import type { SignInProvider } from "@talos/client";

const ORDER: SignInProvider[] = ["apple", "google", "github"];

/**
 * The providers this phone offers to sign in with: the ones the server has configured, or only `only` (the ones an
 * account is linked to). The same on iOS: a person whose account signs in with Google had no way back in on the
 * iPhone. The App Store wants Sign in with Apple beside any other provider's sign-in (its guideline 4.8), so a store
 * build needs the server's Apple sign-in on as well; TestFlight builds take Google as it is.
 */
export function socialProvidersOn(
  on: Partial<Record<SignInProvider, boolean>> | undefined,
  _os: string,
  only?: SignInProvider[],
): SignInProvider[] {
  if (!on) return [];
  return ORDER.filter((p) => on[p] === true && (!only || only.includes(p)));
}

/** What the server's sign-in settings say of its providers (`GET /api/app/auth-config`). */
type ProvidersConfig = { socialProviders?: Partial<Record<SignInProvider, boolean>>; googleRelay?: boolean };

/**
 * Whether this server's Google sign-in goes through TALOS's relay: no Google client of its own, the relay on
 * (docs/adr/doug-0061-google-relay.md, addendum 2026-12-07). Google is then offered on every server, Cloud or one's own.
 */
export const googleThroughRelay = (config: ProvidersConfig | undefined): boolean =>
  config?.googleRelay === true && config.socialProviders?.google !== true;

/** The providers the server has on, Google also where it signs in through the relay. */
export function providersOf(config: ProvidersConfig | undefined): Partial<Record<SignInProvider, boolean>> | undefined {
  if (!config?.socialProviders) return undefined;
  return googleThroughRelay(config) ? { ...config.socialProviders, google: true } : config.socialProviders;
}
