import { BlockList, isIP } from "node:net";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { withoutTrailingSlashes } from "../../runner/install-script";
import { clientIp, requestLimitIp } from "../http/client-ip";
import { apiError, errorResponse } from "../http/errors";
import { type AppDeps, json } from "./app/context";

const tags = ["Desktop app"];

/**
 * Where desktop builds live (ADR 0036 §9): public or private GitHub Releases.
 * Convention: tag `talos-desktop-v<semver>`; per platform a download with its
 * `.sha256` and an updater bundle with its minisign signature `.sig` (Tauri
 * updater), named as `desktopAssets` says; an optional line
 * `min-version: x.y.z` in the release body (the rest of the body is the notes).
 */
// TALOS: a prefix of this fork's own. The upstream's `desktop-v*` tags arrive with every sync and name commits
// that are not this fork's builds, so its releases are tagged apart from them.
export const DESKTOP_TAG_PREFIX = "talos-desktop-v";
const TAURI_ARCHIVE = `${DESKTOP_TAG_PREFIX}0.8.19`;
const TAURI_HANDOFF = `${DESKTOP_TAG_PREFIX}0.8.40`;
const LATEST_TTL_MS = 5 * 60_000;
const GITHUB_API = "https://api.github.com";
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Orders two versions by their numbers; a pre-release (`1.2.3-beta`) is before its release. */
export function compareVersions(a: string, b: string): number {
  const [numsA = "", preA] = a.split(/-(.*)/s);
  const [numsB = "", preB] = b.split(/-(.*)/s);
  const x = numsA.split(".").map(Number);
  const y = numsB.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (preA === undefined && preB !== undefined) return 1;
  if (preA !== undefined && preB === undefined) return -1;
  return 0;
}
const FILE_NAME = /^[\w.-]{1,200}$/;

export interface DesktopRelease {
  version: string;
  /** The download's path here (`/api/desktop/download/…`); the routes put `PUBLIC_URL` in front. */
  url: string;
  sha256: string;
  notes: string;
  publishedAt: string;
  minVersion?: string;
  /** The Tauri updater bundle (a path too) and its signature; absent on builds made before the updater. */
  updater?: { url: string; signature: string };
  /**
   * Linux only: the AppImage as a download of its own (a path too), for a distribution that takes no deb (Arch,
   * Fedora…). It runs as it is and updates itself. Absent when the release has no AppImage or no checksum of it.
   */
  appImage?: { url: string; sha256: string };
  /** A Mac's last build of the Tauri era, for a Mac the newest build doesn't run on (below macOS 13). */
  legacy?: { version: string; url: string; sha256: string };
}

interface GitHubAsset {
  name: string;
  url: string;
  size?: number;
  content_type?: string;
}

interface GitHubRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  published_at?: string | null;
  created_at?: string;
  assets?: GitHubAsset[];
}

export type MacArch = "arm64" | "x64" | "universal";
export const dmgName = (version: string, arch: MacArch = "arm64") => `TALOS_${version}_${arch}.dmg`;
export const updaterName = (version: string, arch: MacArch = "arm64") => `TALOS_${version}_${arch}.app.tar.gz`;

/**
 * A release file by its TALOS name, or by the name builds had before the rename (`agentes_<version>_…`), so the
 * releases published before it keep serving.
 */
export const findAsset = <A extends { name: string }>(assets: readonly A[], name: string): A | undefined =>
  assets.find((a) => a.name === name) ?? assets.find((a) => a.name === name.replace(/^TALOS_/, "agentes_"));

/** First matching release file among ordered candidate names (per-arch first, universal fallback for older builds). */
export const findAnyAsset = <A extends { name: string }>(
  assets: readonly A[],
  names: readonly string[],
): A | undefined => {
  for (const name of names) {
    const found = findAsset(assets, name);
    if (found) return found;
  }
  return undefined;
};

/**
 * The builds the app comes in, as `/desktop/latest` and the updater ask for them (Tauri's `{{target}}` and
 * `{{arch}}`): ARM64 (`darwin`) and Intel (`darwin-x64`) on Mac, and Windows and Linux for x64 (`windows`, `linux`)
 * and ARM64.
 */
export type DesktopTarget =
  | "darwin"
  | "darwin-x64"
  | "darwin-tauri"
  | "darwin-x64-tauri"
  | "windows"
  | "windows-arm64"
  | "linux"
  | "linux-arm64"
  | "linux-tauri"
  | "linux-arm64-tauri"
  | "windows-tauri"
  | "windows-arm64-tauri";

/**
 * `darwin-tauri` is the Mac build of the Tauri era: the newest release that carries no Electron manifest. Electron's
 * builds always have `latest-mac.yml` (electron-builder writes it, desktop.yml publishes it); a Tauri release never
 * has, whatever its version. What an installed Tauri Mac app is offered while `DESKTOP_BRIDGE_MAC` is off, and what
 * the download page offers a Mac below macOS 13 (docs/adr/doug-0104-desktop-electron.md, addendum 2026-12-03).
 */
export const ELECTRON_MAC_MARK = "latest-mac.yml";

/**
 * The manifest that marks a release as Electron's, for each `-tauri` key (`DESKTOP_BRIDGE_LINUX`, `DESKTOP_BRIDGE_WINDOWS`):
 * a Tauri-era release has none of them. Windows' two architectures share `latest.yml`, and macOS's share `latest-mac.yml`;
 * Linux has one per architecture.
 */
const ELECTRON_MARK = {
  "darwin-tauri": ELECTRON_MAC_MARK,
  "darwin-x64-tauri": ELECTRON_MAC_MARK,
  "linux-tauri": "latest-linux.yml",
  "linux-arm64-tauri": "latest-linux-arm64.yml",
  "windows-tauri": "latest.yml",
  "windows-arm64-tauri": "latest.yml",
} as const;
type TauriKey = keyof typeof ELECTRON_MARK;

/** The build a `-tauri` key stands for. */
const baseTarget = (target: DesktopTarget): Exclude<DesktopTarget, TauriKey> =>
  target.endsWith("-tauri")
    ? (target.slice(0, -"-tauri".length) as
        | "darwin"
        | "darwin-x64"
        | "linux"
        | "linux-arm64"
        | "windows"
        | "windows-arm64")
    : (target as never);

/** Ordered candidate asset names for a target (macOS tries per-arch first and falls back to pre-split `universal`). */
export function desktopAssetCandidates(key: DesktopTarget, version: string): { download: string[]; updater: string[] } {
  const target = baseTarget(key);
  if (target === "darwin" || target === "darwin-x64") {
    const arch: MacArch = target === "darwin" ? "arm64" : "x64";
    return {
      download: [dmgName(version, arch), dmgName(version, "universal")],
      updater: [updaterName(version, arch), updaterName(version, "universal")],
    };
  }
  const single = desktopAssets(target, version);
  return { download: [single.download], updater: [single.updater] };
}

/**
 * A build's files in a release: what a person downloads, and what the app's updater installs. Windows'
 * installer is its own updater bundle; on Linux the deb is the download (a deb updates by downloading again)
 * and the AppImage updates itself, and is offered as a second download (`DesktopRelease.appImage`). The CI names
 * them (.github/workflows/desktop.yml).
 */
export function desktopAssets(key: DesktopTarget, version: string): { download: string; updater: string } {
  const target = baseTarget(key);
  if (target === "windows" || target === "windows-arm64") {
    const installer = `TALOS_${version}_${target === "windows" ? "x64" : "arm64"}-setup.exe`;
    return { download: installer, updater: installer };
  }
  if (target === "linux" || target === "linux-arm64") {
    const arch = target === "linux" ? "amd64" : "arm64";
    return { download: `TALOS_${version}_${arch}.deb`, updater: `TALOS_${version}_${arch}.AppImage` };
  }
  const macArch: MacArch = target === "darwin-x64" ? "x64" : "arm64";
  return { download: dmgName(version, macArch), updater: updaterName(version, macArch) };
}

/** Architectures, as Rust (`aarch64`, `x86_64`) and Node (`arm64`, `x64`) name them. */
const ARM64 = new Set(["aarch64", "arm64"]);
const X64 = new Set(["x86_64", "x64"]);

/** The query's build when there is one for it: ARM64 on Mac when the arch isn't said, x64 elsewhere. */
export function desktopTarget(target: string | undefined, arch: string | undefined): DesktopTarget | null {
  if (target === "darwin") {
    if (!arch || ARM64.has(arch)) return "darwin";
    return X64.has(arch) ? "darwin-x64" : null;
  }
  if (target === "windows" || target === "linux") {
    if (!arch || X64.has(arch)) return target;
    if (!ARM64.has(arch)) return null;
    return target === "windows" ? "windows-arm64" : "linux-arm64";
  }
  return null;
}

/**
 * `DESKTOP_BRIDGE_TEST_IPS` as a list of addresses and ranges (IPv4 and IPv6), or null when it is empty. The config has
 * checked every entry, so the boot has already failed on one that isn't.
 */
export function bridgeTestList(entries: readonly string[] | undefined): BlockList | null {
  if (!entries?.length) return null;
  const list = new BlockList();
  for (const entry of entries) {
    const [address = "", bits] = entry.split("/");
    const type = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(bits), type);
  }
  return list;
}

/**
 * Whether the request's real client address is in `list`: the address the server's own rule gives (`clientIp`: `x-forwarded-for`
 * from the right, past `TRUSTED_PROXIES` and internal hops, which is what the proxy in front appended; what the client
 * wrote further left never counts). Only from `x-forwarded-for` itself: a request without it did not come through the
 * proxy, and `x-real-ip` / `cf-connecting-ip` are the client's to write.
 */
export function listed(
  list: BlockList,
  headers: { get(name: string): string | null },
  trustedProxies: readonly string[] | undefined,
): boolean {
  const forwarded = headers.get("x-forwarded-for");
  if (!forwarded) return false;
  const ip = clientIp(forwarded, undefined, trustedProxies).replace(/^::ffff:/, "");
  const family = isIP(ip);
  return family !== 0 && list.check(ip, family === 6 ? "ipv6" : "ipv4");
}

/**
 * The web view of an installed Tauri app: `tauri://localhost` on macOS and Linux, `http(s)://tauri.localhost` on
 * Windows. The Electron app and the site never send these.
 */
export function tauriApp(origin: string | null | undefined): boolean {
  return origin === "tauri://localhost" || origin === "http://tauri.localhost" || origin === "https://tauri.localhost";
}

/** A deb or an AppImage: Linux, either architecture. */
const onLinux = (target: DesktopTarget) => baseTarget(target).startsWith("linux");

/**
 * Where a release body's first-open steps start (`.github/desktop-install.md`, added by the desktop CI): they are for
 * people downloading from the release page, not the app's update notes (ADR 0036 §10).
 */
export const INSTALL_NOTES_MARK = "<!-- install -->";

/** `min-version: x.y.z` out of a release body, and the notes without that line or the first-open steps. */
export function parseReleaseBody(body: string | null | undefined): { notes: string; minVersion?: string } {
  let minVersion: string | undefined;
  const text = body ?? "";
  const cut = text.indexOf(INSTALL_NOTES_MARK);
  const lines = (cut < 0 ? text : text.slice(0, cut)).split(/\r?\n/).filter((line) => {
    const m = line.match(/^\s*min-version:\s*v?(\S+)\s*$/i);
    if (!m) return true;
    if (m[1] && SEMVER.test(m[1])) minVersion = m[1];
    return false;
  });
  return { notes: lines.join("\n").trim(), ...(minVersion ? { minVersion } : {}) };
}

/** The first 64-hex word of a `.sha256` file (`shasum -a 256` writes `<hash>  <file>`). */
export function parseSha256(text: string): string | null {
  return text.match(/\b([0-9a-f]{64})\b/i)?.[1]?.toLowerCase() ?? null;
}

interface ReleaseSource {
  token: string | undefined;
  repo: string;
  fetch?: typeof fetch;
  now?: () => number;
  publicCatalog?: () => Promise<GitHubRelease[]>;
}

const publicAssetUrl = (repo: string, tag: string, name: string) =>
  `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

export function createDesktopSource({
  publicReleases,
  ...source
}: ReleaseSource & { publicReleases: boolean }): ReleaseSource {
  if (!publicReleases) return source;
  const http = source.fetch ?? fetch;
  const now = source.now ?? Date.now;
  const api = `${GITHUB_API}/repos/${source.repo}/releases`;
  let cached: { until: number; pending: Promise<GitHubRelease[]> } | undefined;

  async function load() {
    const response = await http(`${api}?per_page=30`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const releases = (await response.json()) as GitHubRelease[];
    if (releases.length === 30) {
      await Promise.all(
        [TAURI_ARCHIVE, TAURI_HANDOFF].map(async (tag) => {
          if (releases.some((release) => release.tag_name === tag)) return;
          const archived = await http(`${api}/tags/${tag}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
          if (!archived?.ok) return;
          const release = (await archived.json().catch(() => null)) as GitHubRelease | null;
          if (release?.tag_name === tag) releases.push(release);
        }),
      );
    }
    const version = (release: GitHubRelease) => release.tag_name.slice(DESKTOP_TAG_PREFIX.length);
    return releases
      .filter(
        (release) =>
          !release.draft &&
          !release.prerelease &&
          release.tag_name.startsWith(DESKTOP_TAG_PREFIX) &&
          /^\d+\.\d+\.\d+$/.test(version(release)),
      )
      .sort((left, right) => compareVersions(version(right), version(left)))
      .map((release) => ({
        ...release,
        assets: release.assets?.map((asset) => ({
          ...asset,
          url: publicAssetUrl(source.repo, release.tag_name, asset.name),
        })),
      }));
  }

  function publicCatalog() {
    if (cached && now() < cached.until) return cached.pending;
    const pending = load().catch((error) => {
      if (cached?.pending === pending) cached.until = now() + 60_000;
      throw error;
    });
    cached = { pending, until: now() + LATEST_TTL_MS };
    return pending;
  }
  return { ...source, token: undefined, publicCatalog };
}

/** A release being read: its version (the tag without its prefix), its assets, and how to read a small one. */
interface ReleaseFiles {
  release: GitHubRelease;
  version: string;
  assets: GitHubAsset[];
  text: (asset: GitHubAsset) => Promise<string>;
}

/**
 * Reads one kind of release, by tag prefix (`desktop-v*`, or `v*` for the server), with the token
 * (`fetch` injectable: tests use a fake GitHub). The newest one with what `key` needs (`has`: a
 * release may lack a platform), as `read` makes it, is cached 5 minutes per process and key; the
 * release list too, once for every key.
 */
function releaseReader<T, K extends string>(
  options: ReleaseSource & {
    prefix: string;
    has?: (assets: GitHubAsset[], version: string, key: K) => boolean;
    read: (r: ReleaseFiles, key: K) => Promise<T | null>;
  },
) {
  const http = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const enabled = Boolean(options.token || options.publicCatalog);
  const latest = new Map<K, { at: number; value: Promise<T | null> }>();
  let list: { at: number; value: GitHubRelease[] } | null = null;
  const headers = () => ({
    authorization: `Bearer ${options.token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "TALOS",
  });

  async function getJson<R>(path: string): Promise<R | null> {
    const res = await http(`${GITHUB_API}${path}`, { headers: headers() });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return (await res.json()) as R;
  }

  /**
   * An asset's bytes: GitHub redirects to a signed URL, which must not get our token. `range`: the part a
   * client asked for (differential updates or resumed downloads), asked of the signed URL, never with our token.
   */
  async function assetResponse(asset: GitHubAsset, range?: string | null): Promise<Response> {
    if (options.publicCatalog) return http(asset.url, { redirect: "follow", ...(range ? { headers: { range } } : {}) });
    const first = await http(asset.url, {
      headers: { ...headers(), accept: "application/octet-stream" },
      redirect: "manual",
    });
    const location = first.headers.get("location");
    if (first.status >= 300 && first.status < 400 && location) {
      return http(location, { redirect: "follow", ...(range ? { headers: { range } } : {}) });
    }
    return first;
  }

  const versionOf = (tag: string) => tag.slice(options.prefix.length);
  const ours = (r: GitHubRelease) => r.tag_name.startsWith(options.prefix) && SEMVER.test(versionOf(r.tag_name));

  async function releaseList(): Promise<GitHubRelease[]> {
    if (options.publicCatalog) return options.publicCatalog();
    if (list && now() - list.at < LATEST_TTL_MS) return list.value;
    const value = (await getJson<GitHubRelease[]>(`/repos/${options.repo}/releases?per_page=30`)) ?? [];
    list = { at: now(), value };
    return value;
  }

  async function readLatest(key: K): Promise<T | null> {
    const release = (await releaseList()).find(
      (r) =>
        !r.draft && !r.prerelease && ours(r) && (options.has?.(r.assets ?? [], versionOf(r.tag_name), key) ?? true),
    );
    if (!release) return null;
    const text = async (asset: GitHubAsset) => {
      const response = await assetResponse(asset);
      if (!response.ok) throw new Error(`GitHub asset answered ${response.status}`);
      return response.text();
    };
    return options.read({ release, version: versionOf(release.tag_name), assets: release.assets ?? [], text }, key);
  }

  /** One asset of the published release of this kind and version, as GitHub lists it; null when it isn't one. */
  async function releaseAsset(version: string, file: string): Promise<GitHubAsset | null> {
    if (!enabled || !SEMVER.test(version) || !FILE_NAME.test(file)) return null;
    const tag = `${options.prefix}${version}`;
    const release = options.publicCatalog
      ? (await options.publicCatalog()).find((entry) => entry.tag_name === tag)
      : await getJson<GitHubRelease>(`/repos/${options.repo}/releases/tags/${encodeURIComponent(tag)}`);
    if (!release || release.draft || release.tag_name !== tag) return null;
    return (release.assets ?? []).find((a) => a.name === file) ?? null;
  }

  return {
    enabled,

    /** One asset of the release of this kind and version, without its bytes: its tag, name and size. */
    async asset(version: string, file: string): Promise<{ tag: string; name: string; size?: number } | null> {
      const asset = await releaseAsset(version, file);
      return asset ? { tag: `${options.prefix}${version}`, name: asset.name, size: asset.size } : null;
    },

    /** The newest published release of this kind with what `key` needs, as `read` makes it; null when there is none. */
    async latest(key: K): Promise<T | null> {
      if (!enabled) return null;
      const cached = latest.get(key);
      if (cached && now() - cached.at < LATEST_TTL_MS) return cached.value;
      const value = readLatest(key).catch((error) => {
        if (latest.get(key)?.value === value) latest.delete(key);
        throw error;
      });
      latest.set(key, { at: now(), value });
      return value;
    },

    /**
     * The bytes of one asset of the release of this kind and version (the part `range` names, when it does); null
     * when it isn't one.
     */
    async download(
      version: string,
      file: string,
      range?: string | null,
    ): Promise<{ response: Response; name: string } | null> {
      const asset = await releaseAsset(version, file);
      if (!asset) return null;
      const response = await assetResponse(asset, range);
      // 416: the range asked past the end of the file, which the client must hear.
      return response.ok || response.status === 416 ? { response, name: asset.name } : null;
    },
  };
}

/**
 * The newest `desktop-v*` release with a platform's download and checksum (and the updater bundle, when
 * signed): a release may lack a platform, which then keeps the newest one that has it.
 */
function desktopReader(options: ReleaseSource) {
  return releaseReader<DesktopRelease, DesktopTarget>({
    ...options,
    prefix: DESKTOP_TAG_PREFIX,
    has: (assets, version, target) =>
      findAnyAsset(assets, desktopAssetCandidates(target, version).download) !== undefined &&
      (!target.endsWith("-tauri") || !assets.some((a) => a.name === ELECTRON_MARK[target as TauriKey])),
    read: async ({ release, version, assets, text }, target) => {
      const names = desktopAssetCandidates(target, version);
      const file = findAnyAsset(assets, names.download);
      if (!file) return null;
      const sumAsset = assets.find((a) => a.name === `${file.name}.sha256`);
      const sha256 = sumAsset ? parseSha256(await text(sumAsset)) : null;
      if (!sha256) return null;
      const { notes, minVersion } = parseReleaseBody(release.body);
      const bundle = findAnyAsset(assets, names.updater);
      const sigAsset = bundle ? assets.find((a) => a.name === `${bundle.name}.sig`) : undefined;
      const signature = bundle && sigAsset ? (await text(sigAsset)).trim() : "";
      // On Linux the updater bundle is the AppImage, which is also a download when its checksum is there.
      const imageSum = onLinux(target) && bundle ? assets.find((a) => a.name === `${bundle.name}.sha256`) : undefined;
      const imageSha = imageSum ? parseSha256(await text(imageSum)) : null;
      return {
        version,
        url: `/api/desktop/download/${version}/${file.name}`,
        sha256,
        notes,
        publishedAt: release.published_at ?? release.created_at ?? "",
        ...(minVersion ? { minVersion } : {}),
        ...(bundle && signature
          ? { updater: { url: `/api/desktop/download/${version}/${bundle.name}`, signature } }
          : {}),
        ...(bundle && imageSha
          ? { appImage: { url: `/api/desktop/download/${version}/${bundle.name}`, sha256: imageSha } }
          : {}),
      };
    },
  });
}

export function createDesktopReleases(options: ReleaseSource) {
  const releases = desktopReader(options);
  const catalog = options.publicCatalog;
  const tauri = catalog
    ? desktopReader({
        ...options,
        publicCatalog: async () =>
          (await catalog()).filter((entry) => entry.tag_name === TAURI_ARCHIVE || entry.tag_name === TAURI_HANDOFF),
      })
    : releases;
  return { ...releases, tauriLatest: tauri.latest };
}

/**
 * The Electron app's update feed (`electron-updater`'s generic provider, read at
 * `/api/desktop/electron-update/<file>`): the manifest of each system, which electron-builder writes beside its
 * builds, and the builds and blockmaps those manifests name. Each manifest is read from the newest published
 * `talos-desktop-v*` release that has it, so a release without a system keeps the newest one that has it.
 */
export const ELECTRON_MANIFESTS: readonly string[] = [
  "latest-mac.yml",
  "latest.yml",
  "latest-linux.yml",
  "latest-linux-arm64.yml",
];

/** What a build of the app is called (`artifactName` in electron-builder.yml): `TALOS_<version>_<arch>.<ext>`, and its `.blockmap`. */
const ELECTRON_BUILD =
  /^TALOS_(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)_[\w.-]+\.(?:dmg|zip|exe|AppImage|deb)(?:\.blockmap)?$/;

/** The version a build's name carries, or null when the name is not one of an app build. */
export function electronBuildVersion(file: string): string | null {
  const version = ELECTRON_BUILD.exec(file)?.[1];
  return version && SEMVER.test(version) ? version : null;
}

export interface ElectronManifest {
  version: string;
  yaml: string;
}

export function createElectronFeed(options: ReleaseSource) {
  return releaseReader<ElectronManifest, string>({
    ...options,
    prefix: DESKTOP_TAG_PREFIX,
    has: (assets, _version, name) => assets.some((a) => a.name === name),
    read: async ({ version, assets, text }, name) => {
      const manifest = assets.find((a) => a.name === name);
      return manifest ? { version, yaml: await text(manifest) } : null;
    },
  });
}

export type ElectronFeed = ReturnType<typeof createElectronFeed>;

/**
 * The server's own releases (`v<version>`) carry the native packages (ADR 0060 §2): `native.json`,
 * which names each computer's package with its SHA-256, and `native.json.sig`, its minisign
 * signature. The installer checks that signature with the key pinned in it, so this route needn't
 * be trusted.
 */
export const NATIVE_TAG_PREFIX = "v";
export const NATIVE_MANIFEST = "native.json";

export interface NativeRelease {
  version: string;
  /** `native.json`, byte for byte as published (the signature is over these bytes). */
  manifest: string;
  signature: string;
}

export function createNativeReleases(options: ReleaseSource) {
  const reader = releaseReader<NativeRelease, "native">({
    ...options,
    prefix: NATIVE_TAG_PREFIX,
    read: async ({ version, assets, text }) => {
      const manifest = assets.find((a) => a.name === NATIVE_MANIFEST);
      const signature = assets.find((a) => a.name === `${NATIVE_MANIFEST}.sig`);
      if (!manifest || !signature) return null;
      return { version, manifest: await text(manifest), signature: (await text(signature)).trim() };
    },
  });
  return { ...reader, latest: () => reader.latest("native") };
}

/** How long the mirror's answer about one file is kept: a file there stays; one missing may be on its way. */
const MIRROR_FOUND_TTL_MS = 60 * 60_000;
const MIRROR_MISSING_TTL_MS = 5 * 60_000;
const MIRROR_TIMEOUT_MS = 5_000;

/**
 * The public repository that mirrors the desktop releases (`DESKTOP_DOWNLOADS_REPO`): a person's download goes to
 * GitHub's own address for the file, which is faster than this server passing hundreds of megabytes on. Only a file
 * the mirror has with the private release's size is sent there (asked with a HEAD, no token, the answer kept a while);
 * anything else, or a mirror that doesn't answer, is streamed from the private release as before.
 */
export function createDownloadMirror(options: { repo: string; fetch?: typeof fetch; now?: () => number }) {
  const http = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const known = new Map<string, { at: number; url: string | null }>();
  return {
    /** GitHub's public address for `name` in the release tagged `tag`, or null when the mirror doesn't have that very file. */
    async url(tag: string, name: string, size: number | undefined): Promise<string | null> {
      const url = publicAssetUrl(options.repo, tag, name);
      const key = `${url} ${size ?? ""}`;
      const kept = known.get(key);
      if (kept && now() - kept.at < (kept.url ? MIRROR_FOUND_TTL_MS : MIRROR_MISSING_TTL_MS)) return kept.url;
      try {
        const res = await http(url, {
          method: "HEAD",
          redirect: "follow",
          headers: { "user-agent": "TALOS" },
          signal: AbortSignal.timeout(MIRROR_TIMEOUT_MS),
        });
        const length = Number(res.headers.get("content-length") ?? Number.NaN);
        const same = res.ok && (size === undefined || length === size);
        known.set(key, { at: now(), url: same ? url : null });
        return same ? url : null;
      } catch {
        // Not kept: the next download asks again.
        return null;
      }
    },
  };
}

export type DownloadMirror = ReturnType<typeof createDownloadMirror>;
export type DesktopReleases = ReturnType<typeof createDesktopReleases>;
export type NativeReleases = ReturnType<typeof createNativeReleases>;

/** `/api/desktop/download/latest` for a build, as `/desktop/latest` was asked for it. */
export const latestDownloadPath = (target: string, arch: string | undefined) =>
  `/api/desktop/download/latest?target=${encodeURIComponent(target)}${arch ? `&arch=${encodeURIComponent(arch)}` : ""}`;

/** Light limits: the app checks every 6 hours; downloads are people clicking. */
const LATEST_LIMIT = { limit: 60, windowMs: 60_000 };
const DOWNLOAD_LIMIT = { limit: 20, windowMs: 60_000 };
/**
 * `electron-updater`'s differential download asks for the parts of a build one `Range` request at a time (the
 * `.blockmap` says which): a bucket of its own, so they never meet the full downloads' limit. It must hold a whole
 * update and a retry: the Mac's 0.8.36 → 0.8.37 asks for 222 parts, and a refused one midway breaks the install
 * (electron-updater keeps writing the parts into the file its fallback downloads), which is what 120 a minute did.
 * Apps from 0.8.38 on download the whole build from the mirror instead (`updater.ts`); this is for the ones before.
 */
const RANGE_LIMIT = { limit: 600, windowMs: 60_000 };

const Latest = z
  .object({
    version: z.string().openapi({ example: "0.1.0" }),
    url: z.string().openapi({ description: "Our download URL for the platform's file (opens in the browser)." }),
    sha256: z.string(),
    notes: z.string(),
    publishedAt: z.string(),
    minVersion: z.string().optional().openapi({ description: 'Below this the app says "Atualize para continuar".' }),
    latestUrl: z.string().optional().openapi({
      description:
        "A link with no version in it (`/api/desktop/download/latest`): it downloads whichever build is newest when it is opened. What a person's download button points at, so a page left open or a link passed on never hands out an older build.",
    }),
    appImage: z
      .object({ url: z.string(), sha256: z.string(), latestUrl: z.string().optional() })
      .optional()
      .openapi({ description: "Linux only: the AppImage, for a distribution that takes no deb. It updates itself." }),
    legacy: z.object({ version: z.string(), url: z.string(), sha256: z.string() }).optional().openapi({
      description: "Mac only: the last build of the Tauri era, for a Mac below macOS 13 (the newest needs 13).",
    }),
  })
  .openapi("DesktopRelease");

/**
 * `GET /api/desktop/latest`, `GET /api/desktop/update` (the Tauri updater) and
 * `GET /api/desktop/download/{version}/{file}` (ADR 0036 §9): public, no session;
 * 404 (204 for the updater) when desktop releases are disabled.
 */
export function registerDesktopRoutes(
  api: OpenAPIHono,
  deps: AppDeps,
  releases: DesktopReleases,
  electronFeed?: ElectronFeed,
  mirror?: DownloadMirror,
) {
  const { rateLimiter } = deps.adapters;
  const testList = bridgeTestList(deps.config.DESKTOP_BRIDGE_TEST_IPS);
  const onTestList = (headers: Headers) => testList !== null && listed(testList, headers, deps.config.TRUSTED_PROXIES);
  /**
   * Whether an app of the Tauri era on `platform` is taken to the Electron build: its system's switch, or an address of
   * `DESKTOP_BRIDGE_TEST_IPS` on all three (the first real updates are made from there, the ADR's protocol).
   */
  const bridged = (platform: DesktopTarget, headers: Headers) =>
    (platform.startsWith("darwin")
      ? deps.config.DESKTOP_BRIDGE_MAC
      : platform.startsWith("windows")
        ? deps.config.DESKTOP_BRIDGE_WINDOWS
        : deps.config.DESKTOP_BRIDGE_LINUX) || onTestList(headers);
  // Download links are on `PUBLIC_URL`, whatever address a request came in on.
  const base = withoutTrailingSlashes(deps.config.PUBLIC_URL);

  // The desktop app's web view (origin `tauri://localhost`) reads it with fetch: public data, no credentials.
  api.use("/desktop/latest", async (c, next) => {
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-max-age": "86400",
      });
    }
    await next();
    c.res.headers.set("access-control-allow-origin", "*");
  });

  api.openapi(
    createRoute({
      method: "get",
      path: "/desktop/latest",
      tags,
      summary: "The newest desktop app build (notes, download link, minimum version)",
      request: {
        query: z.object({
          target: z.string().max(20).openapi({ example: "darwin", description: "darwin, windows or linux" }),
          arch: z.string().max(20).optional().openapi({ example: "arm64", description: "arm64 or x64" }),
        }),
      },
      responses: {
        200: json(Latest),
        404: errorResponse("No build for this target (or releases are not configured)"),
        429: errorResponse("Too many requests"),
      },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      const limit = await rateLimiter.consume(`desktop-latest:${ip}`, LATEST_LIMIT);
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
      const { target, arch } = c.req.valid("query");
      // ARM64 or Intel on a Mac; x64 or ARM64 elsewhere.
      const platform = desktopTarget(target, arch);
      // An installed Tauri app asks from its web view (`tauriApp`), and its "Update" installs what `/desktop/update`
      // offers it: until the bridge is on for it, that is the newest Tauri release, so that is the newest version it
      // is told about too. Told about the Electron build, it would promise a version its updater never brings.
      const tauri = platform && tauriApp(c.req.header("origin"));
      // The answer then depends on who asks: no cache may hand it to another.
      if (tauri) c.header("cache-control", "no-store");
      const legacy = platform && tauri && !bridged(platform, c.req.raw.headers);
      const tauriRelease = legacy
        ? await releases.tauriLatest(`${platform}-tauri` as DesktopTarget).catch(() => null)
        : null;
      const latestForClient = tauri ? releases.tauriLatest : releases.latest;
      const release = tauriRelease ?? (platform ? await latestForClient(platform).catch(() => null) : null);
      if (!release) return apiError(c, 404, "desktop.no_release", "No desktop build for this computer yet");
      const { updater: _, appImage, ...latest } = release;
      // A Mac below macOS 13 can't run the newest build: the last one that it can, when it is another release.
      const old =
        (platform === "darwin" || platform === "darwin-x64") && !tauriRelease
          ? await releases.latest("darwin-tauri").catch(() => null)
          : null;
      // The link a person's button takes: resolved when it is opened (an installed Tauri app keeps its own release).
      const always = tauri ? null : latestDownloadPath(target, arch);
      return c.json(
        {
          ...latest,
          url: `${base}${latest.url}`,
          ...(always ? { latestUrl: `${base}${always}` } : {}),
          ...(appImage
            ? {
                appImage: {
                  ...appImage,
                  url: `${base}${appImage.url}`,
                  ...(always ? { latestUrl: `${base}${always}&file=appimage` } : {}),
                },
              }
            : {}),
          ...(old && old.version !== latest.version
            ? { legacy: { version: old.version, url: `${base}${old.url}`, sha256: old.sha256 } }
            : {}),
        },
        200,
      );
    },
  );

  // The app's updater (Rust, no web view): Tauri's format, 204 when there is nothing to install.
  // It installs only a newer version whose bundle matches the public key built into the app.
  api.get("/desktop/update", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const limit = await rateLimiter.consume(`desktop-update:${ip}`, LATEST_LIMIT);
    if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
    // The answer depends on who asks (a switch, a listed address): no cache, in the browser or between, may hand it to another.
    c.header("cache-control", "no-store");
    const platform = desktopTarget(c.req.query("target"), c.req.query("arch"));
    // On Linux the updater bundle is the AppImage, which only an AppImage install takes in place: a deb (or an
    // app that doesn't say which it is, `bundle`) updates by downloading again, from `/desktop/latest`'s link.
    if (platform && onLinux(platform) && c.req.query("bundle") !== "appimage") return c.body(null, 204);
    // A Mac app of the Tauri era can't be told apart from one on macOS 13 or later (the request carries no system
    // version), and the Electron build only opens on 13: until `DESKTOP_BRIDGE_MAC` is on, it keeps being offered the
    // newest Tauri release, which is the one it already has.
    // Windows and Linux the same, each with its own switch. A request from an address of `DESKTOP_BRIDGE_TEST_IPS` gets the
    // bridge on all three, whatever the switches say: the first real updates are made from there (the ADR's protocol).
    const key = platform && !bridged(platform, c.req.raw.headers) ? (`${platform}-tauri` as DesktopTarget) : platform;
    const release = key ? await releases.tauriLatest(key).catch(() => null) : null;
    if (!release?.updater) return c.body(null, 204);
    // Nothing to install for an app on the newest version or past it (a build of ours not released yet): 204.
    const current = c.req.query("current");
    if (current && SEMVER.test(current) && compareVersions(release.version, current) <= 0) return c.body(null, 204);
    return c.json(
      {
        version: release.version,
        notes: release.notes,
        pub_date: release.publishedAt,
        url: `${base}${release.updater.url}`,
        signature: release.updater.signature,
      },
      200,
    );
  });

  // The newest build's download, whatever it is when the link is opened: a page left open for days, a link passed on
  // in a chat or an email, and the buttons on the site always bring the newest version (never the one the page was
  // loaded with). A redirect to the version's own link, so the file keeps its name and the mirror serves it.
  api.get("/desktop/download/latest", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const limit = await rateLimiter.consume(`desktop-download-latest:${ip}`, LATEST_LIMIT);
    if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
    c.header("cache-control", "no-store");
    const platform = desktopTarget(c.req.query("target"), c.req.query("arch"));
    const release = platform ? await releases.latest(platform).catch(() => null) : null;
    const file = c.req.query("file") === "appimage" ? release?.appImage : release;
    if (!file) return apiError(c, 404, "desktop.no_release", "No desktop build for this computer yet");
    return c.redirect(`${base}${file.url}`, 302);
  });

  registerDownload(api, deps, "desktop", releases, mirror);
  if (electronFeed) registerElectronUpdate(api, deps, releases, electronFeed, mirror);
}

/**
 * `GET /api/desktop/electron-update/{file}` (the Electron app's `electron-updater`, generic provider): a system's
 * manifest (`latest-mac.yml`, `latest.yml`, `latest-linux.yml`, `latest-linux-arm64.yml`) as the release published
 * it, and the builds and blockmaps a manifest names, by their own names (which carry the version), streamed under our
 * headers with the byte ranges differential downloads ask for. Public, no session; 404 when releases are disabled.
 */
function registerElectronUpdate(
  api: OpenAPIHono,
  deps: AppDeps,
  releases: DesktopReleases,
  feed: ElectronFeed,
  mirror?: DownloadMirror,
) {
  api.get("/desktop/electron-update/:file", async (c) => {
    const file = c.req.param("file");
    const manifest = ELECTRON_MANIFESTS.includes(file);
    const version = manifest ? null : electronBuildVersion(file);
    if (!manifest && !version) return apiError(c, 404, "desktop.not_found", "This build is not available");
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    // A ranged request is a part of a build a differential update asks for; a whole one is a download.
    const ranged = !manifest && c.req.header("range") !== undefined;
    const limit = await deps.adapters.rateLimiter.consume(
      `${manifest ? "desktop-electron-feed" : ranged ? "desktop-electron-range" : "desktop-electron-download"}:${ip}`,
      manifest ? LATEST_LIMIT : ranged ? RANGE_LIMIT : DOWNLOAD_LIMIT,
    );
    if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
    if (manifest) {
      const found = await feed.latest(file).catch(() => null);
      if (!found) return apiError(c, 404, "desktop.no_release", "No desktop build for this computer yet");
      return c.body(found.yaml, 200, {
        "content-type": "text/yaml; charset=utf-8",
        "cache-control": "public, max-age=60",
        "x-content-type-options": "nosniff",
      });
    }
    const range = c.req.header("range");
    // Several ranges in one request (the differential download of builds before 0.8.35): GitHub's storage refuses
    // them, so they are refused here at once, and the updater falls back to the whole file instead of failing.
    if (range?.includes(",")) return c.body(null, 416, { "accept-ranges": "bytes" });
    // A whole build goes to the public mirror's copy when it has the very same file, as a download does: 240 MB never
    // pass through this server.
    if (mirror && !ranged) {
      const asset = await releases.asset(version ?? "", file).catch(() => null);
      const there = asset ? await mirror.url(asset.tag, asset.name, asset.size) : null;
      if (there) return c.redirect(there, 302);
    }
    const found = await releases.download(version ?? "", file, range).catch(() => null);
    if (!found) return apiError(c, 404, "desktop.not_found", "This build is not available");
    const upstream = found.response;
    const headers = new Headers({
      "content-type": upstream.headers.get("content-type") || "application/octet-stream",
      "content-disposition": `attachment; filename="${savedName(found.name, "desktop")}"`,
      "cache-control": "private, max-age=300",
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
    });
    for (const name of ["content-length", "content-range"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    const status = upstream.status === 206 || upstream.status === 416 ? upstream.status : 200;
    return new Response(status === 416 ? null : upstream.body, { status, headers });
  });
}

/**
 * TALOS: the name a downloaded desktop build is saved under. Builds are published as `TALOS_<version>_…`; the
 * ones published before the rename (`agentes_<version>_…`) are saved under the product's name too.
 */
export const savedName = (name: string, kind: "desktop" | "native") =>
  kind === "desktop" ? name.replace(/^agentes_/, "TALOS_") : name;

/** `GET /api/<kind>/download/{version}/{file}`: one asset of a release, streamed under our own headers. */
function registerDownload(
  api: OpenAPIHono,
  deps: AppDeps,
  kind: "desktop" | "native",
  releases: DesktopReleases | NativeReleases,
  mirror?: DownloadMirror,
) {
  api.get(`/${kind}/download/:version/:file`, async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const limit = await deps.adapters.rateLimiter.consume(`${kind}-download:${ip}`, DOWNLOAD_LIMIT);
    if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
    const range = c.req.header("range");
    // A whole download goes to the public mirror's copy when it has the very same file; a piece (a resumed download)
    // keeps coming from here, where it started.
    if (mirror && !range) {
      const asset = await releases.asset(c.req.param("version"), c.req.param("file")).catch(() => null);
      const there = asset ? await mirror.url(asset.tag, asset.name, asset.size) : null;
      if (there) return c.redirect(there, 302);
    }
    const found = await releases.download(c.req.param("version"), c.req.param("file"), range).catch(() => null);
    if (!found) return apiError(c, 404, `${kind}.not_found`, "This build is not available");
    const upstream = found.response;
    const headers = new Headers({
      "content-type": upstream.headers.get("content-type") || "application/octet-stream",
      "content-disposition": `attachment; filename="${savedName(found.name, kind)}"`,
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
    });
    const length = upstream.headers.get("content-length");
    if (length) headers.set("content-length", length);
    // Resumable downloads (a 170 MB .dmg over a bad connection): the pieces pass through as the storage gave them.
    headers.set("accept-ranges", "bytes");
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) headers.set("content-range", contentRange);
    const status = upstream.status === 206 || upstream.status === 416 ? upstream.status : 200;
    return new Response(status === 416 ? null : upstream.body, { status, headers });
  });
}

const NativeLatest = z
  .object({
    version: z.string().openapi({ example: "1.4.0" }),
    manifest: z.string().openapi({
      description:
        '`native.json` as published: `{ version, storage, files: { "<os>-<arch>": { name, sha256, size } } }`.',
    }),
    signature: z.string().openapi({ description: "`native.json.sig`: its minisign signature (the updater's key)." }),
  })
  .openapi("NativeRelease");

/**
 * `GET /api/native/latest` and `GET /api/native/download/{version}/{file}` (ADR 0060 §2): the packages
 * of TALOS without Docker, for the installer. Public, no session; 404 without `DESKTOP_RELEASES_TOKEN`.
 */
export function registerNativeRoutes(api: OpenAPIHono, deps: AppDeps, releases: NativeReleases) {
  api.openapi(
    createRoute({
      method: "get",
      path: "/native/latest",
      tags: ["Native install"],
      summary: "The newest TALOS packages that run without Docker, and their signature",
      responses: {
        200: json(NativeLatest),
        404: errorResponse("No packages yet (or releases are not configured)"),
        429: errorResponse("Too many requests"),
      },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      const limit = await deps.adapters.rateLimiter.consume(`native-latest:${ip}`, LATEST_LIMIT);
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
      const release = await releases.latest().catch(() => null);
      if (!release) return apiError(c, 404, "native.no_release", "No packages of this version yet");
      return c.json(release, 200);
    },
  );
  registerDownload(api, deps, "native", releases);
}
