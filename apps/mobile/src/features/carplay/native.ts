import { NativeEventEmitter, NativeModules, Platform } from "react-native";
import type { CarState } from "./logic";

/**
 * The car's screen (plugins/carplay, docs/adr/doug-0130-carplay-voice.md). The native side exists only in an iPhone
 * build made with `TALOS_CARPLAY=1`: in any other, `carNative()` is null and nothing here runs.
 */
export interface CarStatus {
  connected: boolean;
  /** The app is the one on the car's screen. */
  active: boolean;
  mic: "granted" | "denied" | "undetermined";
  /** Rows a list takes in this car. */
  maxItems: number;
}

export interface CarVoiceView {
  states: { id: CarState; titles: string[]; seconds: number }[];
  state: CarState;
  labels: { mute: string; unmute: string; end: string; agents: string };
}

export interface CarNoticeView {
  titles: string[];
  /** The button that tries again; left out: none. */
  talk?: string;
  agents?: string;
}

export interface CarAgentsView {
  title: string;
  items: { id: string; name: string; detail: string; current: boolean }[];
}

export type CarEvent =
  | { type: "active" | "background" | "disconnect" }
  | { type: "talk" | "mute" | "end" | "agents" | "agentsClosed" }
  | { type: "agent"; id: string }
  | { type: "interrupted" }
  | { type: "resumed"; resume: boolean };

export interface CarNative {
  status(): Promise<CarStatus>;
  /** Resolves once the voice screen is up: only then may the microphone open. */
  showVoice(view: CarVoiceView): Promise<boolean>;
  setState(id: CarState): void;
  showNotice(view: CarNoticeView): Promise<boolean>;
  showAgents(view: CarAgentsView): Promise<boolean>;
  onEvent(listener: (e: CarEvent) => void): void;
}

interface NativeDougCar {
  status(): Promise<CarStatus>;
  showVoice(view: CarVoiceView): Promise<boolean>;
  setState(id: string): void;
  showNotice(view: CarNoticeView): Promise<boolean>;
  showAgents(view: CarAgentsView): Promise<boolean>;
  addListener(name: string): void;
  removeListeners(count: number): void;
}

export function carNative(): CarNative | null {
  if (Platform.OS !== "ios") return null;
  const native = NativeModules.DougCar as NativeDougCar | undefined;
  if (!native) return null;
  const events = new NativeEventEmitter(native);
  return {
    status: () => native.status(),
    showVoice: (view) => native.showVoice(view),
    setState: (id) => native.setState(id),
    showNotice: (view) => native.showNotice(view),
    showAgents: (view) => native.showAgents(view),
    onEvent: (listener) => void events.addListener("car", (e) => listener(e as CarEvent)),
  };
}
