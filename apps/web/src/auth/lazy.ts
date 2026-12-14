import type { AuthClient } from "./client";

/**
 * Every method of `AuthClient`, so the lazy client has each one as its own property. A Proxy with an empty target
 * had none: the wrappers that add to `signOut` (`{ ...client, signOut }`) copied nothing, and signing in, signing
 * up and every provider's sign-in were "not a function" on the login page. Typed against the interface, so a new
 * method that isn't listed here fails the typecheck.
 */
const METHODS: Record<keyof AuthClient, true> = {
  signIn: true,
  signUp: true,
  updateName: true,
  sendVerificationEmail: true,
  signInSocial: true,
  requestPasswordReset: true,
  resetPassword: true,
  signOut: true,
  desktopOpen: true,
  desktopRequestCode: true,
  desktopHandoff: true,
  desktopRedeem: true,
  signInOneTime: true,
  ownerClaim: true,
};

/** An `AuthClient` whose code (Better Auth's client) loads on its first call, off the page's first paint. */
export function lazyAuthClient(load: () => Promise<AuthClient>): AuthClient {
  let promise: Promise<AuthClient> | null = null;
  const loaded = () => {
    promise ??= load();
    return promise;
  };
  const client: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const name of Object.keys(METHODS) as (keyof AuthClient)[]) {
    client[name] = async (...args: unknown[]) => {
      const real = await loaded();
      return (real[name] as (...a: unknown[]) => unknown).apply(real, args);
    };
  }
  return client as unknown as AuthClient;
}
