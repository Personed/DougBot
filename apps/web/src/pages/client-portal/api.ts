import type { ClientPortalData, MarkInput, PortalActions, PortalFiles } from "./types";

/**
 * The client's page talking to its own link (`/p/api/<token>`, apps/server/src/routes/portal-public.ts): no session,
 * no cookie, only the token in the address. Every write answers when it is kept; the page then reads itself again.
 */

export class PortalRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const portalBase = (token: string) => `/p/api/${encodeURIComponent(token)}`;

export async function readPortal(token: string): Promise<ClientPortalData | "missing"> {
  const res = await fetch(portalBase(token), { headers: { accept: "application/json" }, credentials: "omit" });
  if (res.status === 404) return "missing";
  if (!res.ok) throw new PortalRequestError(res.status, "failed", "The page couldn't be read");
  return (await res.json()) as ClientPortalData;
}

export function portalFiles(token: string, data: ClientPortalData): PortalFiles {
  const base = portalBase(token);
  return {
    media: (id) => `${base}/files/${encodeURIComponent(id)}`,
    mark: (noteId, fileId) => `${base}/marks/${encodeURIComponent(noteId)}/files/${encodeURIComponent(fileId)}`,
    download: (postId) => `${base}/posts/${encodeURIComponent(postId)}/download`,
    logo: data.client.logo ? `${base}/logo` : null,
  };
}

async function call(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, credentials: "omit" });
  if (res.ok) return;
  let code = "failed";
  let message = "";
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    code = body.error?.code ?? code;
    message = body.error?.message ?? "";
  } catch {
    // An answer with no body: its status says enough.
  }
  throw new PortalRequestError(res.status, code, message);
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** The contact's name the page remembers on this browser, sent with what the client does: the team reads who. */
const by = () => {
  try {
    return localStorage.getItem("portal.by") ?? undefined;
  } catch {
    return undefined;
  }
};

export function portalActions(token: string, refresh: () => Promise<void>): PortalActions {
  const base = portalBase(token);
  const post = (id: string) => `${base}/posts/${encodeURIComponent(id)}`;
  const then = async (work: Promise<void>) => {
    await work;
    await refresh();
  };
  const markForm = (input: MarkInput) => {
    const form = new FormData();
    form.append("version", String(input.version));
    for (const [key, value] of [
      ["page", input.page],
      ["x", input.x],
      ["y", input.y],
      ["atSeconds", input.atSeconds],
    ] as const) {
      if (typeof value === "number") form.append(key, String(value));
    }
    form.append("text", input.text);
    if (input.voice) {
      form.append("voice", input.voice.blob, input.voice.fileName);
      form.append("seconds", String(input.voice.seconds));
      form.append("wave", input.voice.wave.map((h) => h.toFixed(2)).join(","));
    }
    for (const file of input.files) form.append("files", file, file.name);
    form.append("links", JSON.stringify(input.links));
    const name = by();
    if (name) form.append("by", name);
    return form;
  };
  return {
    open: (id) => then(call(`${post(id)}/open`, json({ by: by() }))),
    mark: (id, input) => then(call(`${post(id)}/marks`, { method: "POST", body: markForm(input) })),
    unmark: (noteId) => then(call(`${base}/marks/${encodeURIComponent(noteId)}`, { method: "DELETE" })),
    send: (id) => then(call(`${post(id)}/send`, json({ by: by() }))),
    request: (id, input) =>
      then(call(`${post(id)}/request`, { method: "POST", body: markForm({ ...input, voice: null }) })),
    approve: (id, version) => then(call(`${post(id)}/approve`, json({ version, by: by() }))),
    readNotices: (ids) => then(call(`${base}/notices/read`, json(ids === "all" ? { all: true } : { ids }))),
  };
}
