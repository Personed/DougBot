/**
 * The maps in replies (docs/adr/doug-0054-rich-answers.md): tiles fetched by the server from one service
 * (`MAP_TILES_URL`, OpenStreetMap's own by default) and kept a while, so the apps ask only us and no person's address
 * reaches the tile service. A tile is `{z}/{x}/{y}`, in the service's one (light) look: the apps dim it in dark mode.
 */

export const DEFAULT_MAP_TILES_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const MAP_MAX_ZOOM = 19;

export interface MapTile {
  bytes: Uint8Array;
  contentType: string;
}

export interface MapTileDeps {
  /** `MAP_TILES_URL`; unset: the default; `off`: no maps. */
  template?: string | null;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

const CACHE_BYTES = 128 * 1024 * 1024;
const TILE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8_000;
const USER_AGENT = "TALOS/1.0 (+https://talos.app)";

const cache = new Map<string, MapTile>();
let cachedBytes = 0;

/** Whether maps are on for this server. */
export const mapsOn = (template: string | null | undefined) => (template ?? "").trim().toLowerCase() !== "off";

/** A tile's place, checked: zoom 0 to 19, x and y within it. Null when it isn't one. */
export function tileOf(z: string, x: string, y: string) {
  const [zn, xn, yn] = [z, x, y].map((v) => (/^\d{1,7}$/.test(v) ? Number(v) : -1)) as [number, number, number];
  if (zn < 0 || zn > MAP_MAX_ZOOM) return null;
  const size = 2 ** zn;
  if (xn < 0 || yn < 0 || xn >= size || yn >= size) return null;
  return { z: zn, x: xn, y: yn };
}

/** A tile, from the cache or the service; null when the service doesn't give it (or maps are off). */
export async function mapTile(
  tile: { z: number; x: number; y: number },
  deps: MapTileDeps = {},
): Promise<MapTile | null> {
  if (!mapsOn(deps.template)) return null;
  const template = deps.template?.trim() || DEFAULT_MAP_TILES_URL;
  const key = `${tile.z}/${tile.x}/${tile.y}`;
  const held = cache.get(key);
  if (held) {
    cache.delete(key);
    cache.set(key, held);
    return held;
  }
  const url = template
    .replaceAll("{z}", String(tile.z))
    .replaceAll("{x}", String(tile.x))
    .replaceAll("{y}", String(tile.y));
  if (!/^https:\/\//i.test(url)) return null;
  const open = deps.fetch ?? ((u: string, init?: RequestInit) => fetch(u, init));
  const res = await open(url, {
    headers: { "user-agent": USER_AGENT, accept: "image/png,image/webp,image/*" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!res?.ok) return null;
  const contentType = res.headers.get("content-type") ?? "";
  if (!/^image\/(png|jpeg|webp)/.test(contentType)) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > TILE_BYTES) return null;
  const got = { bytes, contentType };
  cache.set(key, got);
  cachedBytes += bytes.byteLength;
  for (const [k, v] of cache) {
    if (cachedBytes <= CACHE_BYTES) break;
    cachedBytes -= v.bytes.byteLength;
    cache.delete(k);
  }
  return got;
}

/** Test seam. */
export function forgetMapTiles() {
  cache.clear();
  cachedBytes = 0;
}
