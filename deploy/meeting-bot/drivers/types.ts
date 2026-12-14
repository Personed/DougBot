import type { BrowserHandle } from "../chrome";
import type { ObservedParticipant } from "../gate";

export interface DriverJoinInput {
  meetingUrl: string;
  displayName: string;
  transparencyNotice: string;
  sessionCode: string;
  lobbyTimeoutSec: number;
  useLogoCamera: boolean;
}

export type DriverFailureCode =
  | "captcha"
  | "bot_blocked"
  | "signin_required"
  | "lobby_timeout"
  | "denied"
  | "chat_closed"
  | "notice_unconfirmed"
  | "chat_lost"
  | "platform_changed"
  | "network";

export interface DriverChatObservation {
  chatReadable: boolean;
  stopRequested: boolean;
}

export interface DriverRoomSnapshot {
  inCall: boolean;
  activeSpeaker: string;
  participants: ObservedParticipant[] | null;
  totalCount: number;
  chat: DriverChatObservation;
}

export interface MeetingPlatformDriver {
  readonly platform: "google_meet" | "microsoft_teams" | "fixture";
  joinAndWaitLobby(
    browser: BrowserHandle,
    input: DriverJoinInput,
    onState: (state: "joining" | "in_lobby" | "gating") => void,
    isCancelled: () => boolean,
  ): Promise<{ ok: true } | { ok: false; reason: DriverFailureCode }>;
  postAndConfirmNotice(
    browser: BrowserHandle,
    notice: string,
    sessionCode: string,
  ): Promise<{ ok: true } | { ok: false; reason: "chat_closed" | "notice_unconfirmed" }>;
  observeRoom(browser: BrowserHandle, sessionCode: string, joinedAtMs: number): Promise<DriverRoomSnapshot>;
  leaveCall(browser: BrowserHandle): Promise<void>;
}
