/** A portal client as `portal-client-logo.ts` finds it: its id and the name the team gave it, if any. */
export interface NamedClient {
  id: string;
  name: string | null;
}

/** Lower case, no accents, letters and digits only: "Globex Inc." and "globex-inc" read the same. */
export const plainName = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * The one client `wanted` names: its shown name or its id, ignoring case, accents and punctuation; failing that, the one
 * whose name or id starts with it. Throws, listing the clients, when it names none or several.
 */
export function matchPortalClient(clients: readonly NamedClient[], wanted: string): NamedClient {
  const key = plainName(wanted);
  const keysOf = (c: NamedClient) => [plainName(c.id), ...(c.name ? [plainName(c.name)] : [])];
  const exact = clients.filter((c) => keysOf(c).includes(key));
  if (exact.length === 1 && exact[0]) return exact[0];
  const start = exact.length === 0 ? clients.filter((c) => keysOf(c).some((k) => k.startsWith(key))) : [];
  if (start.length === 1 && start[0]) return start[0];
  const seen = clients.map((c) => (c.name ? `${c.name} (${c.id})` : c.id)).join(", ");
  throw new Error(`"${wanted}" is ${exact.length + start.length > 0 ? "more than one client" : "no client"}: ${seen}`);
}
