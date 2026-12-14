import { contextBridge, ipcRenderer } from "electron";
import { LOCAL_APP_CHANNELS } from "../shared/local-apps";

/**
 * Sandboxed preload for standalone Mini-App windows (adapted from OpenMausBot, Apache-2.0).
 * Exposes ONLY frozen `window.__talosLocalApp`, requiring nothing outside `electron`.
 */

type Answer = { ok: true; value: unknown } | { ok: false; error: string };

async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const answer = (await ipcRenderer.invoke(channel, payload)) as Answer;
  if (answer && answer.ok === true) return answer.value as T;
  throw new Error(answer && typeof answer.error === "string" ? answer.error : "failed");
}

const api = Object.freeze({
  openChat: (input: { orgId: string; channelId: string; threadId?: string | null }) =>
    call<void>(LOCAL_APP_CHANNELS.openChat, {
      orgId: input?.orgId,
      channelId: input?.channelId,
      threadId: input?.threadId ?? null,
    }),
  install: (input: { orgId: string; appId: string; name: string }) =>
    call(LOCAL_APP_CHANNELS.install, { orgId: input?.orgId, appId: input?.appId, name: input?.name }),
  uninstall: (input: { orgId: string; appId: string }) =>
    call(LOCAL_APP_CHANNELS.uninstall, { orgId: input?.orgId, appId: input?.appId }),
  addToDesktop: (input: { orgId: string; appId: string; name: string }) =>
    call(LOCAL_APP_CHANNELS.addToDesktop, { orgId: input?.orgId, appId: input?.appId, name: input?.name }),
  removeFromDesktop: (input: { orgId: string; appId: string }) =>
    call(LOCAL_APP_CHANNELS.removeFromDesktop, { orgId: input?.orgId, appId: input?.appId }),
  listInstalled: (input: { orgId: string }) => call(LOCAL_APP_CHANNELS.listInstalled, { orgId: input?.orgId }),
});

contextBridge.exposeInMainWorld("__talosLocalApp", api);

try {
  contextBridge.executeInMainWorld({
    func: (name: string) => {
      const value = (window as unknown as Record<string, unknown>)[name];
      if (value && typeof value === "object") Object.freeze(value);
    },
    args: ["__talosLocalApp"],
  });
} catch {
  // Already read-only across contextIsolation boundary.
}
