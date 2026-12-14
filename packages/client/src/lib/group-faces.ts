/**
 * A group's face where it has no photo (docs/adr/doug-0055-redesign-vidro.md, addendum of 21 November 2026): two of
 * its agents' faces, the team's before the Doug, else the "#". Never one face alone and never a person's: a single
 * face (Bia's initial "B" on #general, an iPhone QA of 6 December 2026) reads as a conversation with that one person.
 * The same in both themes, on the header and in the list, on the web and the phone.
 */
export const GROUP_FACES = 2;

/** A roster's member names its kind (`type`); a list of agents has none and is all agents. */
const isAgent = (m: object) => !("type" in m) || m.type === undefined || m.type === "agent";

export function groupFaces<T extends object>(
  members: readonly T[],
  opts: { photo: boolean; isDoug?: (m: T) => boolean },
): T[] {
  if (opts.photo) return [];
  const agents = members.filter(isAgent);
  const doug = opts.isDoug;
  const team = doug ? [...agents.filter((a) => !doug(a)), ...agents.filter((a) => doug(a))] : agents;
  return team.length >= GROUP_FACES ? team.slice(0, GROUP_FACES) : [];
}

/** What a group with no photo and no pair of agents shows: the "#", never its name's first letter. */
export const GROUP_MARK = "#";
