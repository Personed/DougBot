/**
 * What a new version brings, shown when an open tab finds the server updated (`app-version.ts`): the commits between
 * the one this tab runs and the server's, from the build's `release.json` (apps/web/vite-release-notes.ts).
 */
import { useSyncExternalStore } from "react";

export interface ReleaseNote {
  sha: string;
  text: string;
}

export interface UpdateReady {
  /** The server's version (`GET /api/instance`), when it said. */
  version: string | null;
  /** The server's commit, its first 8 characters. */
  commit: string;
  /** Newest first: what came since this tab's commit (all the build kept when this tab's isn't among them). */
  notes: ReleaseNote[];
}

/** The commit this page was built from, as index.html names it; null in development. */
export function loadedCommit(doc: Document = document): string | null {
  return doc.querySelector<HTMLMetaElement>('meta[name="talos-commit"]')?.content || null;
}

/** The release file's notes since `loaded`: none when the server runs the same commit, null when the file is bad. */
export function updateFrom(release: unknown, loaded: string | null, version: string | null): UpdateReady | null {
  if (!release || typeof release !== "object") return null;
  const { commit, notes } = release as { commit?: unknown; notes?: unknown };
  if (typeof commit !== "string" || !Array.isArray(notes)) return null;
  const clean = notes.filter(
    (n): n is ReleaseNote =>
      !!n && typeof n === "object" && typeof n.sha === "string" && typeof n.text === "string" && n.text.length > 0,
  );
  const until = loaded ? clean.findIndex((n) => n.sha === loaded) : -1;
  return { version, commit, notes: until >= 0 ? clean.slice(0, until) : loaded === commit ? [] : clean };
}

/** The server's release file and version now (revalidated), or null when it has none (an older server, development). */
export async function fetchUpdate(loaded: string | null): Promise<UpdateReady | null> {
  try {
    const [release, instance] = await Promise.all([
      fetch("/release.json", { cache: "no-store", credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/instance", { cache: "no-store", credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    const version = typeof instance?.version === "string" ? instance.version : null;
    return updateFrom(release, loaded, version);
  } catch {
    // Not JSON (a server from before the file answers index.html) or offline.
    return null;
  }
}

let ready: UpdateReady | null = null;
let dismissed = false;
const watchers = new Set<() => void>();
const emit = () => {
  for (const w of watchers) w();
};

/** The card's state: the update, until "Depois" puts it away (the next page change still loads it). */
export const updateCard = {
  show(update: UpdateReady) {
    ready = update;
    dismissed = false;
    emit();
  },
  dismiss() {
    dismissed = true;
    emit();
  },
  get: () => (dismissed ? null : ready),
  subscribe(watcher: () => void) {
    watchers.add(watcher);
    return () => void watchers.delete(watcher);
  },
};

export const useUpdateCard = () => useSyncExternalStore(updateCard.subscribe, updateCard.get, updateCard.get);
