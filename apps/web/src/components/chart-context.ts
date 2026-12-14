import type { AgentColor } from "@talos/ui/boot";
import { createContext } from "react";

/**
 * The color of the agent who wrote the message (its charts take its tones); sky elsewhere. In TALOS (`PIXEL_ART`
 * off) its bot's own color, a hex (`botColorOf`).
 */
export const ChartAccent = createContext<AgentColor>("sky");

/**
 * The agent's message a chart is in, where it can be pinned to a board as a widget (ADR 0135): its "Pin" button.
 * Null elsewhere (a notice, a consultation): no button.
 */
export const ChartMessage = createContext<{ messageId: string; agentId: string } | null>(null);
