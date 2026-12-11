import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appDocsUrl } from "@talos/i18n/docs";

/**
 * The owner's update button (docs/adr/doug-0063-update-from-the-app.md). The server can't replace its own container,
 * so it only knows two things: which commit it runs (`DOUG_COMMIT`, baked in by the Dockerfile) and which commit the
 * newest published image carries (its registry, read without an account). The machine's updater
 * (`deploy/update/doug-update.sh`) does the rest. The two talk through three small files in a folder of `FILES_DIR`,
 * which the updater reads and writes with `docker compose exec`:
 *
 * - `agent`: the updater's heartbeat, `{ at }`, rewritten every minute while it runs;
 * - `request`: written here when the owner asks, `{ at, to }`, removed by the updater when it starts;
 * - `status`: written by the updater, `{ state: "updating" | "done" | "failed", at, from?, to? }`.
 */

export const UPDATE_FOLDER = ".doug-update";
/** How long without a heartbeat before the updater counts as gone. */
export const UPDATER_STALE_MS = 5 * 60_000;
/** How often the published image is read again. */
export const LATEST_TTL_MS = 3 * 60 * 60_000;
/** How many changes the card lists. */
export const CHANGES_SHOWN = 12;

/** The one command that updates a docker-compose install, run in its folder (SELF_HOSTING.md, "Updating"). */
export const UPDATE_COMMAND = "docker compose pull && docker compose up -d";

/** On a server held on a version, the same after taking its pin out of .env (`-i.bak` works on Linux and a Mac). */
export const UNPIN_COMMAND = `sed -i.bak '/^TALOS_IMAGE=/d' .env && ${UPDATE_COMMAND}`;

/**
 * Whether `TALOS_IMAGE` holds a version: a digest, a version tag or an image of this machine, which the updater
 * leaves alone (`held` in deploy/updater/update.sh) and `docker compose pull` brings nothing new of.
 */
export function holdsVersion(image: string | undefined) {
  if (!image) return false;
  if (image.includes("@") || !image.includes("/")) return true;
  const tag = image.slice(image.lastIndexOf("/") + 1).split(":")[1];
  return tag !== undefined && tag !== "latest" && tag !== "edge";
}

/**
 * The guide's address: the public install page's "Upgrades" section. The source repository can be private, where a
 * link into it is a 404 for whoever isn't invited, so the guide lives on the site, which anyone can open.
 */
export function updateGuideUrl(_sourceUrl?: string) {
  return appDocsUrl("install-on-a-server", "upgrades");
}

/** How this install is updated by hand: the guide and the command for it, its pin taken out first where it has one. */
export type UpdateHowTo = { guideUrl: string; command: string; pinned?: true };

export function updateHowTo(input: {
  /** `TALOS_IMAGE`, which a docker-compose install passes to the app with the rest of .env. */
  image: string | undefined;
  guideUrl?: string | null | undefined;
  command?: string | null | undefined;
}): UpdateHowTo {
  return {
    guideUrl: input.guideUrl ?? updateGuideUrl(),
    ...(holdsVersion(input.image)
      ? { command: UNPIN_COMMAND, pinned: true as const }
      : { command: input.command ?? UPDATE_COMMAND }),
  };
}

export type UpdateState = "idle" | "requested" | "updating" | "done" | "failed";

export type ServerUpdateView = {
  /** This server's commit, null when the image doesn't say. */
  current: string | null;
  /** The newest published image's commit, null when it couldn't be read or doesn't say. */
  latest: string | null;
  /** A newer image is published. */
  available: boolean;
  /** How many commits the newest image is ahead, when the source repository says. */
  behind: number | null;
  /** Its newest changes' first lines, newest first (at most `CHANGES_SHOWN`). */
  changes: string[];
  /** The machine's updater answered within `UPDATER_STALE_MS`: the button works. */
  updater: boolean;
  state: UpdateState;
  /** When the state last changed (ISO), null in `idle`. */
  since: string | null;
  /** How to update by hand, for where the button can't (no updater on the machine). */
  howTo: UpdateHowTo;
};

export type ServerUpdateDeps = {
  /** `FILES_DIR`; without it there is nowhere to meet the updater. */
  filesDir: string | undefined;
  commit: string | undefined;
  image: string;
  /** `TALOS_IMAGE`: the version this install is held on, if any. */
  pinnedImage?: string | undefined;
  /** `SOURCE_URL`: a GitHub repository lists the changes. */
  sourceUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
};

type Latest = { commit: string | null; at: number };
let latestCache: { image: string; value: Latest } | null = null;
const changesCache = new Map<string, { behind: number | null; changes: string[] }>();

/** Test hook: forget what was read from the registry and GitHub. */
export function resetServerUpdateCache() {
  latestCache = null;
  changesCache.clear();
}

/** `ghcr.io/org/name:tag` → its parts; null when it isn't one. */
export function parseImage(image: string): { registry: string; repo: string; tag: string } | null {
  const m = /^([a-z0-9.-]+(?::\d+)?)\/([a-z0-9._/-]+):([\w.-]+)$/.exec(image);
  return m ? { registry: m[1] as string, repo: m[2] as string, tag: m[3] as string } : null;
}

const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(",");

type Manifest = {
  manifests?: { digest: string; platform?: { os?: string; architecture?: string } }[];
  config?: { digest: string };
};

/** The commit in the published image's `DOUG_COMMIT`, read from its registry; null when it has none or can't be read. */
export async function publishedCommit(image: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const ref = parseImage(image);
  if (!ref) return null;
  const base = `https://${ref.registry}`;
  const get = async (url: string, headers: Record<string, string> = {}) => {
    const res = await fetcher(url, { headers, signal: AbortSignal.timeout(15_000), redirect: "follow" });
    if (!res.ok) throw new Error(`registry ${res.status}`);
    return res.json() as Promise<unknown>;
  };
  try {
    const { token } = (await get(`${base}/token?scope=repository:${ref.repo}:pull`)) as { token?: string };
    const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    let manifest = (await get(`${base}/v2/${ref.repo}/manifests/${ref.tag}`, {
      ...auth,
      accept: MANIFEST_TYPES,
    })) as Manifest;
    if (manifest.manifests) {
      // A multi-platform index: the machine this server runs on, else the first real platform.
      const arch = process.arch === "arm64" ? "arm64" : "amd64";
      const real = manifest.manifests.filter((m) => m.platform?.os === "linux");
      const pick = real.find((m) => m.platform?.architecture === arch) ?? real[0];
      if (!pick) return null;
      manifest = (await get(`${base}/v2/${ref.repo}/manifests/${pick.digest}`, {
        ...auth,
        accept: MANIFEST_TYPES,
      })) as Manifest;
    }
    if (!manifest.config) return null;
    const blob = (await get(`${base}/v2/${ref.repo}/blobs/${manifest.config.digest}`, auth)) as {
      config?: { Env?: string[] };
    };
    const line = blob.config?.Env?.find((e) => e.startsWith("DOUG_COMMIT="));
    const commit = line?.slice("DOUG_COMMIT=".length) ?? "";
    return /^[0-9a-f]{7,40}$/.test(commit) ? commit : null;
  } catch {
    return null;
  }
}

/** `https://github.com/org/repo` → `org/repo`; null for anything else. */
export function githubRepoOf(url: string): string | null {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return m ? (m[1] as string) : null;
}

/** What the newer commit brings, from GitHub's public compare (no merges, newest first). */
export async function changesBetween(
  sourceUrl: string,
  from: string,
  to: string,
  fetcher: typeof fetch = fetch,
): Promise<{ behind: number | null; changes: string[] }> {
  const repo = githubRepoOf(sourceUrl);
  if (!repo) return { behind: null, changes: [] };
  const key = `${repo}:${from}:${to}`;
  const cached = changesCache.get(key);
  if (cached) return cached;
  try {
    const res = await fetcher(`https://api.github.com/repos/${repo}/compare/${from}...${to}`, {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { behind: null, changes: [] };
    const body = (await res.json()) as {
      ahead_by?: number;
      commits?: { commit: { message: string }; parents?: unknown[] }[];
    };
    const changes = (body.commits ?? [])
      .filter((c) => (c.parents?.length ?? 1) < 2)
      .map((c) => (c.commit.message.split("\n")[0] ?? "").trim())
      .filter(Boolean)
      .reverse()
      .slice(0, CHANGES_SHOWN);
    const value = { behind: typeof body.ahead_by === "number" ? body.ahead_by : null, changes };
    changesCache.set(key, value);
    return value;
  } catch {
    return { behind: null, changes: [] };
  }
}

const sameCommit = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const timeOf = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);

/** What the owner's card shows. */
export async function serverUpdateView(deps: ServerUpdateDeps): Promise<ServerUpdateView> {
  const now = (deps.now?.() ?? new Date()).getTime();
  const fetcher = deps.fetch ?? fetch;
  if (!latestCache || latestCache.image !== deps.image || now - latestCache.value.at > LATEST_TTL_MS) {
    latestCache = { image: deps.image, value: { commit: await publishedCommit(deps.image, fetcher), at: now } };
  }
  const latest = latestCache.value.commit;
  const current = deps.commit ?? null;
  const available = latest !== null && (current === null || !sameCommit(current, latest));
  const { behind, changes } =
    available && current
      ? await changesBetween(deps.sourceUrl, current, latest, fetcher)
      : { behind: null, changes: [] };

  let updater = false;
  let state: UpdateState = "idle";
  let since: string | null = null;
  if (deps.filesDir) {
    const dir = join(deps.filesDir, UPDATE_FOLDER);
    const [agent, request, status] = await Promise.all(
      ["agent", "request", "status"].map((f) => readJson(join(dir, f))),
    );
    const beat = timeOf(agent?.at);
    updater = beat !== null && now - beat < UPDATER_STALE_MS;
    const statusAt = timeOf(status?.at);
    const requestAt = timeOf(request?.at);
    if (requestAt !== null && (statusAt === null || requestAt > statusAt)) {
      state = "requested";
      since = new Date(requestAt).toISOString();
    } else if (statusAt !== null && ["updating", "done", "failed"].includes(String(status?.state))) {
      state = status?.state as UpdateState;
      since = new Date(statusAt).toISOString();
      // A finished update reads as idle the day after, and a done one at once when this server is the new image.
      if (state !== "updating" && now - statusAt > 24 * 60 * 60_000) state = "idle";
    }
  }
  const howTo = updateHowTo({ image: deps.pinnedImage });
  return { current, latest, available, behind, changes, updater, state, since, howTo };
}

/** The owner asked: leave the request where the updater looks. Refused without `FILES_DIR` or anything newer. */
export async function requestServerUpdate(deps: ServerUpdateDeps): Promise<ServerUpdateView> {
  const view = await serverUpdateView(deps);
  if (!deps.filesDir || !view.available || !view.updater) return view;
  if (view.state === "requested" || view.state === "updating") return view;
  const dir = join(deps.filesDir, UPDATE_FOLDER);
  await mkdir(dir, { recursive: true });
  const now = deps.now?.() ?? new Date();
  // Written whole, then moved in place: the updater never reads half a file.
  const tmp = join(dir, `request.${process.pid}.tmp`);
  await writeFile(tmp, JSON.stringify({ at: now.toISOString(), to: view.latest }));
  await rename(tmp, join(dir, "request"));
  return serverUpdateView(deps);
}
