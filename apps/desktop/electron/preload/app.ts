/**
 * The preload of the app's own windows (the popover, welcome, Preferences and the notch): pages of the app itself, not
 * the server's. Each gets the label the main process gave its window, the calls its window may make (the same table
 * the main process checks again), the events the main process sends, and the popover's resize.
 * Sandboxed: it requires nothing but `electron`.
 */
import { contextBridge, ipcRenderer } from "electron";
import { APP_EVENTS, CHANNELS, WINDOW_COMMANDS, type WindowLabel } from "../shared/commands";

type Answer = { ok: true; value: unknown } | { ok: false; error: string };
type Listener = (payload: unknown) => void;

const label = ipcRenderer.sendSync(CHANNELS.windowLabel) as WindowLabel | null;

if (label && Object.hasOwn(WINDOW_COMMANDS, label)) {
  const allowed = WINDOW_COMMANDS[label];

  const invoke = async (cmd: unknown, args?: unknown): Promise<unknown> => {
    if (typeof cmd !== "string" || !allowed.includes(cmd)) throw new Error("forbidden_command");
    const given = args !== null && typeof args === "object" && !Array.isArray(args) ? args : {};
    const answer = (await ipcRenderer.invoke(CHANNELS.invoke, cmd, given)) as Answer;
    if (answer && answer.ok === true) return answer.value;
    throw answer && typeof answer.error === "string" ? answer.error : "failed";
  };

  /** One listener on the one channel the events come on, each subscription asking for its own event. */
  const on = (event: unknown, listener: unknown): (() => void) => {
    if (typeof event !== "string" || !APP_EVENTS.includes(event) || typeof listener !== "function") {
      throw new Error("forbidden_event");
    }
    const handle = (_: unknown, message: { event?: unknown; payload?: unknown }) => {
      if (message && message.event === event) (listener as Listener)(message.payload ?? null);
    };
    ipcRenderer.on(CHANNELS.event, handle);
    return () => {
      ipcRenderer.removeListener(CHANNELS.event, handle);
    };
  };

  const resize = (width: unknown, height: unknown): void => {
    if (typeof width === "number" && typeof height === "number") ipcRenderer.send(CHANNELS.resize, width, height);
  };

  contextBridge.exposeInMainWorld("__talosElectron", Object.freeze({ window: label, invoke, on, resize }));
}
