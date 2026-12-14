import type { LiveVoice } from "@talos/client";

/**
 * Whether the composer's live-voice button may start a call now, pure so it is unit-tested: only a server that said the
 * voice is off stops it (while it is asked, or from a server that doesn't say, the call code decides, as before).
 */
export const liveVoiceReady = (status: Pick<LiveVoice, "state"> | null | undefined) => status?.state !== "off";
