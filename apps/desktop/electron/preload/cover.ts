/**
 * The main window's cover (the app's own page over the server's while it loads): fourteen calls, and nothing else.
 * Sandboxed: it requires nothing but `electron`.
 */
import { contextBridge, ipcRenderer } from "electron";
import { CHANNELS, COVER_COMMANDS } from "../shared/commands";

type Answer = { ok: true; value: unknown } | { ok: false; error: string };

async function invoke(cmd: unknown, args?: unknown): Promise<unknown> {
  if (typeof cmd !== "string" || !COVER_COMMANDS.includes(cmd)) throw new Error("forbidden_command");
  const given = args !== null && typeof args === "object" && !Array.isArray(args) ? args : {};
  const answer = (await ipcRenderer.invoke(CHANNELS.coverInvoke, cmd, given)) as Answer;
  if (answer && answer.ok === true) return answer.value;
  throw answer && typeof answer.error === "string" ? answer.error : "failed";
}

contextBridge.exposeInMainWorld("__talosCover", Object.freeze({ invoke }));
