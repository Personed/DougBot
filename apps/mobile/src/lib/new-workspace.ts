import type { Me } from "@talos/client";
import { CLOUD_SERVER } from "@talos/client/lib/server";
import { useSyncExternalStore } from "react";
import { serverOf } from "./server-choice";

/**
 * A new workspace asked for from Adicionar workspace (ADR 0154), on TALOS or on the server the app is on: the
 * first run opens on that server once someone is signed in there (straight away, or after its sign-in), until a new
 * workspace is chosen or they go back. `from` is the workspace open when the first run showed (undefined until then):
 * another one chosen means it was made.
 */
export interface NewWorkspaceAsk {
  server: string;
  from?: string | null;
}

let asked: NewWorkspaceAsk | null = null;
const listeners = new Set<() => void>();

function set(next: NewWorkspaceAsk | null) {
  asked = next;
  for (const listener of listeners) listener();
}

export const askNewWorkspace = (server: string) => set({ server });

/**
 * Whether Adicionar workspace offers Novo workspace on `server`, the one the app is on (pure): any server but
 * TALOS, whose own row makes one there, once `me` says the person may make one.
 */
export const offersNewWorkspaceHere = (server: string, me: Me | null | undefined) =>
  server !== CLOUD_SERVER && !!me && me.user.canCreateWorkspace !== false;

/**
 * Whether Adicionar workspace offers a new workspace on TALOS's own server (pure): only to who is signed in there
 * on this phone (`places`, the signed-in ones). To anyone else it would be an invitation to make an account there,
 * which the app doesn't offer (docs/adr/doug-0060-animations.md, addendum 2026-12-05).
 */
export const offersDougWorkspace = (places: readonly string[]) =>
  places.some((place) => serverOf(place) === CLOUD_SERVER);

/** The first run showed over `from`. */
export const newWorkspaceShown = (from: string | null) => {
  if (asked && asked.from === undefined) set({ ...asked, from });
};

export const newWorkspaceDone = () => set(null);

export function useNewWorkspaceAsk() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => asked,
  );
}

/**
 * Whether the ask is over (pure): asked on another server, or a workspace other than the one open when the first run
 * showed is open now (the new one, chosen at the end of the first run).
 */
export const newWorkspaceMade = (ask: NewWorkspaceAsk, open: string | null) =>
  ask.from !== undefined && open !== ask.from;
