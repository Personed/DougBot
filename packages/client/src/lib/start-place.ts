import type { StartChoice } from "../api/types";

export type StartPlace = { kind: "home" } | { kind: "channel"; channelId: string } | { kind: "last"; place: string };

/**
 * Where opening a workspace lands: the chosen channel while the person is in it, the place this device kept
 * (`last`, already checked by the app), else the home. An older server sends no choice: the home.
 */
export function startPlace(
  choice: StartChoice | undefined,
  { last, inChannel }: { last: string | null; inChannel: (channelId: string) => boolean },
): StartPlace {
  if (choice?.page === "channel" && choice.channelId && inChannel(choice.channelId))
    return { kind: "channel", channelId: choice.channelId };
  if (choice?.page === "last" && last) return { kind: "last", place: last };
  return { kind: "home" };
}
