import type { Message } from "@talos/client";
import { createContext, useContext } from "react";
import type { AgentCall } from "./agent-call";
import type { PreviewState, VoicePreviewLike } from "./preview";
import type { RoomCall } from "./room";

export interface LiveVoiceApi {
  /**
   * Calls with agents and Ouvir work in this workspace (its key, the owner's, the wallet or the house voice). False
   * also while the server's answer hasn't come (`known`): a gate that refuses must wait for it, `callAgentOr`.
   */
  available: boolean;
  /** The server answered whether live voice works here (the voice code loads after the app, so not at first). */
  known: boolean;
  room: RoomCall | null;
  roomChannel: string | null;
  startRoom(
    channelId: string,
    agentIds: string[],
    title: string,
    options?: { topic?: string | null; invite?: string[] },
  ): void;
  /** A call with one agent from its conversation: the agent works behind its voice. */
  callAgent(agentId: string, channelId: string): void;
  /**
   * The call button's press: the call once the server says live voice works here, else `needsKey`. Never decided
   * before the answer comes, so a press right after the app opens doesn't say a workspace with a key has none.
   */
  callAgentOr(agentId: string, channelId: string, needsKey: () => void): void;
  agentCall: AgentCall | null;
  listen(message: Message): void;
  /** The voice picker's previews: an agent saying hello in a voice. */
  preview: VoicePreviewLike;
}

export const IDLE_PREVIEW: PreviewState = { key: null, phase: "idle", error: null };

export const LiveVoiceContext = createContext<LiveVoiceApi | null>(null);
export const useLiveVoiceActions = () => useContext(LiveVoiceContext);
