import type { ChatPrefs } from "./chat-look";

/**
 * Whether every option shows here: the person chose it (`advanced`); unset, simple mode. A server from before the
 * choice sends no `chatPrefs` and can't keep it, so there the screens stay as they were, with everything.
 */
export const showsAdvanced = (org: { chatPrefs?: Pick<ChatPrefs, "advanced"> } | null | undefined) =>
  !org || org.chatPrefs === undefined || org.chatPrefs.advanced === true;

/**
 * The lab's shape (doug-0045's addendum of 2026-11-26): the conversations on the left, a slim rail of pages on the
 * right, the conversation's header with its sessions, and only the pages the lab has in the navigation. Everyone's, in
 * a team's workspace and a personal one alike, Modo Dev or not (addendum 2026-12-08: one bar for everyone, each person
 * choosing its pages, `SidebarView.rail`); Modo Dev only adds the technical sections and options (`showsAdvanced`). A
 * server from before the choice keeps everything as it was.
 */
export const labShape = (org: { chatPrefs?: Pick<ChatPrefs, "advanced"> } | null | undefined) =>
  Boolean(org) && org?.chatPrefs !== undefined;
