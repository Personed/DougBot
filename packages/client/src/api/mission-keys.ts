import type { MissionListQuery } from "./types";

/** The sidebar's count of the missions waiting for me (`counts.waitingYou`): the device's snapshot keeps it. */
export const MISSIONS_WAITING_COUNT: MissionListQuery = { status: "waiting_you", limit: 1 };
