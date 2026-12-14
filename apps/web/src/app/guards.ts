import { authConfigQuery, instanceQuery, type Me, meQuery } from "@talos/client/boot";
import { landingFor, settingUp } from "@talos/client/lib/guards";
import { redirect } from "@tanstack/react-router";
import type { RouterContext } from "./router-context";

/**
 * Route guard: the signed-in person, or a redirect to /login that comes back afterwards. With the person already in the
 * cache (every navigation after the first) the answer is synchronous: no promise, so the router goes on in the same
 * task instead of waiting a turn for the same `me` it holds. The decision is the same either way (`ensureQueryData`
 * returns the cached copy whatever its age).
 */
export function requireUser(context: RouterContext, href: string): Me | Promise<Me> {
  const cached = context.queryClient.getQueryData<Me | null>(meQuery(context.api).queryKey);
  if (cached !== undefined) return signedIn(cached, href);
  return context.queryClient.ensureQueryData(meQuery(context.api)).then((me) => signedIn(me, href));
}

function signedIn(me: Me | null, href: string): Me {
  if (!me) throw redirect({ to: "/login", search: { redirect: href } });
  return me;
}

/**
 * The signed-in person, sure to include `orgId` when they belong to it: the
 * cached list can predate a workspace just created or joined, so a miss asks
 * the server again before saying "you're not part of this organization". So can what it says of the
 * onboarding: the copy kept on this device is saved seconds later, and a reload
 * right after finishing would open the onboarding again. Synchronous when the cached person is in the workspace.
 */
export function requireUserIn(context: RouterContext, href: string, orgId: string): Me | Promise<Me> {
  const me = requireUser(context, href);
  return me instanceof Promise
    ? me.then((m) => inWorkspace(context, href, orgId, m))
    : inWorkspace(context, href, orgId, me);
}

/** Whether the guard's person opens `orgId` as it is (`ok`), or the server is asked again first (`ask`). */
export function workspaceGuardStep(me: Me, orgId: string): "ok" | "ask" {
  const org = me.organizations.find((o) => o.id === orgId);
  return org && !settingUp(org) ? "ok" : "ask";
}

function inWorkspace(context: RouterContext, href: string, orgId: string, me: Me): Me | Promise<Me> {
  if (workspaceGuardStep(me, orgId) === "ok") return me;
  const known = me.organizations.some((o) => o.id === orgId);
  const asked = context.queryClient.fetchQuery({ ...meQuery(context.api), staleTime: 0, networkMode: "always" });
  // A workspace the cache knows still opens its onboarding when the server can't answer.
  return (known ? asked.catch(() => me) : asked).then((fresh) => signedIn(fresh, href));
}

/**
 * Where `/` sends the signed-in person (`landingFor`), asking the server again before the onboarding: the copy kept on
 * this device can predate the onboarding's end. Null when they are no longer signed in.
 */
export async function landingIn(context: RouterContext, me: Me, lastOrgId: string | null) {
  const landing = landingFor(me, lastOrgId);
  if (!("to" in landing)) return landing;
  const fresh = await context.queryClient
    .fetchQuery({ ...meQuery(context.api), staleTime: 0, networkMode: "always" })
    .catch(() => me);
  return fresh && landingFor(fresh, lastOrgId);
}

/**
 * `/empresas`, the company request form: self-hosting's alone (ADR doug-0033). The server says where it shows
 * (`landingPage`, `landingPageOn`), and registers the form's routes only there.
 */
export async function showsCompanyRequests(context: RouterContext): Promise<boolean> {
  // The server decides (`landingPage`), the Cloud's public site included: it registers the form's routes only there.
  const config = await context.queryClient.ensureQueryData(authConfigQuery(context.api));
  return config.landingPage === true;
}

/**
 * `/terms`, `/privacy`, `/termos` and `/privacidade`: always TALOS's own documents (`own`), never another project's.
 * On TALOS's own servers (`instance.cloud`, talos.app) the default addresses `/terms` and `/privacy` are them, the
 * English ones, and the sign-in links pick the language (`legalLinkFor`). Any other server sends each to its own page
 * when `TERMS_URL` / `PRIVACY_URL` name one elsewhere; when the setting is this server's own `/termos` or
 * `/privacidade` (the default for a server that names its company, `LEGAL_COMPANY_NAME`) they are TALOS's documents
 * too; and with no page set, there is none (`none`), as before.
 */
export async function legalPage(context: RouterContext, kind: "terms" | "privacy"): Promise<"own" | "none"> {
  const [instance, config] = await Promise.all([
    context.queryClient.ensureQueryData(instanceQuery(context.api)),
    context.queryClient.ensureQueryData(authConfigQuery(context.api)),
  ]);
  const own = kind === "terms" ? config.termsUrl : config.privacyUrl;
  if (!own) return instance.cloud ? "own" : "none";
  const address = new URL(own, window.location.href);
  if (address.origin !== window.location.origin) throw redirect({ href: own });
  // TALOS's own servers serve their documents at the default addresses of both languages.
  if (instance.cloud) return "own";
  // This server's own address: TALOS's page where it is the default one (`/termos`, `/privacidade`). Any other path
  // here is this app's `/terms` or `/privacy` again, which would land back here, and is no page, as it always was.
  return address.pathname === (kind === "terms" ? "/termos" : "/privacidade") ? "own" : "none";
}
