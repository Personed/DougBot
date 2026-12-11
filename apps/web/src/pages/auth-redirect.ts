import type { Me } from "@talos/client";
import { membershipIn } from "@talos/client/lib/guards";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/**
 * If a post-sign-in destination points inside `/org/<orgId>...` and the authenticated user is not a member of `<orgId>`,
 * drop a matching `lastOrg` and send them to `/` (`landingFor`) instead of a dead-end `NotMember` screen.
 */
export function resolvePostAuthRedirect(me: Me | null | undefined, to: string | undefined): string {
  const dest = to ?? "/";
  if (!me) return dest;
  const match = /^\/org\/([^/?#]+)/.exec(dest);
  if (!match) return dest;
  let orgId = match[1] as string;
  try {
    orgId = decodeURIComponent(orgId);
  } catch {
    // Keep the raw segment if malformed.
  }
  if (membershipIn(me, orgId)) return dest;
  if (storage.get(STORAGE_KEYS.lastOrg) === orgId) storage.remove(STORAGE_KEYS.lastOrg);
  return "/";
}
