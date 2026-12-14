/** Where the server is: the page's location (web) or the server's origin, e.g. "https://app.agentes.chat" (phone app). */
export type SocketBase = string | { protocol: string; host: string };

/** "https://app.agentes.chat/x" → { protocol: "https:", host: "app.agentes.chat" } (no `URL`: React Native's is partial). */
function originOf(base: string): { protocol: string; host: string } {
  const m = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]+)/i.exec(base.trim());
  if (!m) throw new Error(`socketUrl: not an absolute URL: ${base}`);
  return { protocol: (m[1] as string).toLowerCase(), host: m[2] as string };
}

/** A WebSocket address on the server: `path` with `params` as its query. */
export function socketUrl(base: SocketBase, path: string, params: Record<string, string | number>) {
  const origin = typeof base === "string" ? originOf(base) : base;
  const protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  const query = Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
  return `${protocol}//${origin.host}${path}?${query}`;
}
