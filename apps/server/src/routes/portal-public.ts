import { eq, schema } from "@dougbot/db";
import {
  CLIENT_NOTE_MAX,
  clientDecision,
  clientPortalFileRange,
  clientPortalFileSize,
  PORTAL_CONTACT_NAME_MAX,
  portalClientOfToken,
} from "@dougbot/engine/approval-portal-clients";
import { syncPortalTaskForItem } from "@dougbot/engine/approval-portal-tasks";
import { portalLogoKeyOf } from "@dougbot/engine/avatars";
import { ConflictError, NotFoundError, ValidationError } from "@dougbot/engine/errors";
import {
  addClientMark,
  CLIENT_ATTACHMENT_BYTES,
  CLIENT_REQUEST_ATTACHMENTS,
  CLIENT_VOICE_BYTES,
  type ClientFile,
  clientApprove,
  clientDownload,
  clientGeneralRequest,
  clientNoteFile,
  clientOpenedPost,
  clientPageData,
  clientReadNotices,
  removeClientMark,
  sendClientMarks,
} from "@dougbot/engine/portal-client-page";
import { STANDING_COLUMNS, workRefusal } from "@dougbot/engine/standing";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { z } from "zod";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { AppDeps } from "./app/context";

/** The client's page's own rate limits: opening it, deciding on a post, and reading each file. */
export const PORTAL_PAGE_PER_IP = { limit: 120, windowMs: 60_000 };
export const PORTAL_DECISION_PER_IP = { limit: 40, windowMs: 60_000 };
export const PORTAL_FILE_PER_IP = { limit: 600, windowMs: 60_000 };

/** The most a mark's or a request's form holds: ten files of 10 MB, a recording, and the words around them. */
export const PORTAL_FORM_BYTES = 110 * 1024 * 1024;

/** The most a decision's body may hold: a note of 4000 characters and the fields around it, far inside this. */
export const PORTAL_DECIDE_BYTES = 64 * 1024;

/** The token's shape in the address: the client's link's own. */
const TOKEN = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/);
const ShortText = (max: number) => z.string().trim().max(max);

/**
 * A file's `Content-Disposition`, for a name that may hold anything a person typed: RFC 6266's two forms. The plain
 * `filename` keeps only ASCII (anything else becomes `_`, quotes and backslashes dropped), so an old client reads a
 * name and never breaks on the header; `filename*` carries the real name as UTF-8 percent-encoding, which every browser
 * since the 2000s prefers. A name with control characters (a newline, a tab) is dropped from the plain form too: a
 * header can't hold them, and an answer that fails to build is a 500 for a file that is perfectly readable.
 */
export function contentDisposition(name: string): string {
  // Control characters (a newline, a tab, DEL), and the two that would end the value or open a parameter, never reach
  // the header: each is read one character at a time, so the pattern holds no control character itself.
  const kept = [...name].filter((ch) => {
    const code = ch.codePointAt(0) ?? 0;
    const control = code < 0x20 || code === 0x7f;
    return !control && ch !== '"' && ch !== "\\";
  });
  const clean = kept.join("").trim() || "file";
  const ascii = [...clean]
    .map((ch) => ((ch.codePointAt(0) ?? 0) < 0x20 || (ch.codePointAt(0) ?? 0) > 0x7e ? "_" : ch))
    .join("");
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const Decision = z
  .object({
    postId: z.string().uuid(),
    decision: z.enum(["approve", "adjust"]),
    /** The version the client had on screen (`409 portal.version_changed` when the post moved on since). */
    version: z.number().int().min(1).optional(),
    text: ShortText(CLIENT_NOTE_MAX).optional(),
    atSeconds: z
      .number()
      .min(0)
      .max(24 * 3600)
      .nullish(),
    page: z.number().int().min(1).max(1000).nullish(),
    x: z.number().min(0).max(1).nullish(),
    y: z.number().min(0).max(1).nullish(),
    by: ShortText(PORTAL_CONTACT_NAME_MAX).nullish(),
  })
  .strict();

/**
 * The client's side of the approval portal (docs/adr/doug-0031-embedded-approval-portal.md): a page with no account,
 * opened by the client's own link (`/p/<token>`), whose data is read at `/p/api/<token>`. The token is the
 * whole of the access, good for one client of one workspace; nothing of the app's signed-in routes is read here, and
 * nothing of the workspace but the client's own name and logo reaches the page. Each answer is `no-store`, and each
 * request counts against a limit of the caller's address.
 *
 * These routes are mounted on the app itself, outside `/api/`, so nothing of the workspace's API is reachable from a
 * client's link and the page loads no session.
 */
export function registerPortalPublicRoutes(app: OpenAPIHono, deps: AppDeps) {
  // A server given a bridge keeps that portal's page: this one is this server's own only.
  if (!deps.adapters.approvalPortalEmbedded || !deps.adapters.approvalPortal) return;
  const { db, adapters, config } = deps;
  const blobs = { db, blobs: adapters.platformBlobs };
  const limited = async (c: { req: { raw: Request } }, rule: { limit: number; windowMs: number }, key: string) => {
    const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
    return !(await adapters.rateLimiter.consume(`portal-public:${key}:${ip}`, rule)).allowed;
  };
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

  /**
   * A decision's body, read in a stream and stopped at `PORTAL_DECIDE_BYTES`: a body past the cap is refused before it
   * is all in memory (`too large`), and the reading never buffers more than the cap for a body that says no length (a
   * chunked one), whatever a caller sends. Bytes are decoded once the whole body is in.
   */
  const decisionBody = async (c: {
    req: { raw: Request };
  }): Promise<{ bytes: Uint8Array<ArrayBuffer> } | { tooLarge: true } | { empty: true }> => {
    const length = c.req.raw.headers.get("content-length");
    if (length !== null && Number(length) > PORTAL_DECIDE_BYTES) return { tooLarge: true };
    const body = c.req.raw.body;
    if (!body) return { empty: true };
    const reader = body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > PORTAL_DECIDE_BYTES) {
          // The rest of the stream is never read: the answer is the refusal, and the caller's bytes stop here.
          await reader.cancel().catch(() => undefined);
          return { tooLarge: true };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (size === 0) return { empty: true };
    const merged = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      merged.set(chunk, at);
      at += chunk.byteLength;
    }
    return { bytes: merged };
  };

  /**
   * The workspace's standing, before anything of the portal answers: a suspended workspace, one being deleted, or one
   * on a hold has its clients' pages closed, as `workRefusal` closes everything that works (standing.ts). Answering
   * nothing (`404`, as a link that names none) is right: the client's page is the workspace's own, not a sign of life
   * from it. Read from `organizations` on every answer, not from a cache: a suspension that just happened closes it at
   * once.
   */
  const closed = async (orgId: string) => {
    const [org] = await db
      .select(STANDING_COLUMNS)
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    return Boolean(workRefusal(org ?? undefined));
  };

  // The page's data, and everything the page needs to draw itself. Opening it marks what waits as seen.
  app.get("/p/api/:token", async (c) => {
    if (!TOKEN.safeParse(c.req.param("token")).success) return notFound();
    if (await limited(c, PORTAL_PAGE_PER_IP, "page")) return apiError(c, 429, "rate_limited", "Slow down");
    const client = await portalClientOfToken(db, c.req.param("token"), config.AGENTES_SECRET);
    if (!client) return notFound();
    if (await closed(client.orgId)) return notFound();
    // Whoever uses the page over the network is offered the server's source (docs/adr/doug-0125-source-offer.md).
    const page = { ...(await clientPageData(db, client)), source: deps.sourceDownload ?? null };
    return c.json(page, 200, { "cache-control": "no-store", "x-robots-tag": "noindex" });
  });

  // The client's decision: approve, or ask for a change (a note, maybe on a second of a video or a spot of a slide).
  // Its body is capped at 64 KiB as it is read: a note holds at most 4000 characters, and a decision never more.
  app.post("/p/api/:token/decide", async (c) => {
    if (!TOKEN.safeParse(c.req.param("token")).success) return notFound();
    if (await limited(c, PORTAL_DECISION_PER_IP, "decide")) return apiError(c, 429, "rate_limited", "Slow down");
    const client = await portalClientOfToken(db, c.req.param("token"), config.AGENTES_SECRET);
    if (!client) return notFound();
    if (await closed(client.orgId)) return notFound();
    const body = await decisionBody(c);
    if ("tooLarge" in body) return apiError(c, 413, "too_large", "The decision is too large");
    let input: unknown = null;
    if ("bytes" in body) {
      try {
        input = JSON.parse(new TextDecoder().decode(body.bytes));
      } catch {
        input = null;
      }
    }
    const parsed = Decision.safeParse(input);
    if (!parsed.success) return apiError(c, 400, "invalid", "Check what you sent");
    // A post takes a decision once: `clientDecision` turns a row still waiting on the client, and refuses a second.
    const result = await clientDecision({ db, wake: () => deps.wakeWorkers?.() }, client, parsed.data);
    // Sync the linked workspace task status immediately (in_review on approval, in_progress on adjustment).
    if (adapters.approvalPortal) {
      await syncPortalTaskForItem(
        { db, pubsub: adapters.pubsub, log: deps.log },
        adapters.approvalPortal,
        client.orgId,
        {
          client: client.client,
          itemId: parsed.data.postId,
        },
      );
    }
    return c.json(result, 200, { "cache-control": "no-store" });
  });

  // A post's file, read through the same token: the client whose link it is owns it, and nothing else.
  app.get("/p/api/:token/files/:fileId", async (c) => {
    if (!TOKEN.safeParse(c.req.param("token")).success) return notFound();
    // A file's id is one of the database's own: anything else names no file, and is answered as a link that names
    // none is, before a query or a store sees it.
    if (!z.string().uuid().safeParse(c.req.param("fileId")).success) return notFound();
    if (await limited(c, PORTAL_FILE_PER_IP, "file")) return apiError(c, 429, "rate_limited", "Slow down");
    const client = await portalClientOfToken(db, c.req.param("token"), config.AGENTES_SECRET);
    if (!client) return notFound();
    if (await closed(client.orgId)) return notFound();
    // The `Range` is worked out from the file's own size, and the store then reads only the part a player asks for
    // (`clientPortalFileRange`): a jump into an hour-long video never pulls the whole of it into memory.
    const read = await clientPortalFileRange(blobs, client, c.req.param("fileId"), c.req.header("range"));
    if (read === "bad") {
      // A part off the end: `416` with the file's whole size (`bytes */size`), so a player rewinds to what exists.
      const size = await clientPortalFileSize(db, client, c.req.param("fileId"));
      const headers: Record<string, string> = { "cache-control": "no-store" };
      if (size !== null) headers["content-range"] = `bytes */${size}`;
      return new Response(null, { status: 416, headers });
    }
    if (!read) return notFound();
    const headers = {
      "content-type": read.contentType,
      // A file's bytes never change under its id: the page keeps them.
      "cache-control": "private, max-age=3600",
      "content-disposition": contentDisposition(read.name),
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    };
    if (!read.part) {
      return new Response(read.body as Uint8Array<ArrayBuffer>, {
        headers: { ...headers, "content-length": String(read.body.length) },
      });
    }
    return new Response(read.body as Uint8Array<ArrayBuffer>, {
      status: 206,
      headers: {
        ...headers,
        "content-length": String(read.body.length),
        "content-range": `bytes ${read.part.start}-${read.part.end}/${read.size}`,
      },
    });
  });

  // ---------- the page in the team portal's structure (docs/adr/doug-0105-client-portal-loop.md §4) ----------

  /** The link's client, or the answer that closes the request: a bad token, too many requests, a closed workspace. */
  const clientOf = async (c: Context, rule: { limit: number; windowMs: number }, key: string) => {
    if (!TOKEN.safeParse(c.req.param("token")).success) return { refused: notFound() };
    if (await limited(c, rule, key)) return { refused: apiError(c, 429, "rate_limited", "Slow down") };
    const client = await portalClientOfToken(db, c.req.param("token") ?? "", config.AGENTES_SECRET);
    if (!client || (await closed(client.orgId))) return { refused: notFound() };
    return { client };
  };
  const done = (c: Context, body: unknown = { ok: true }) => c.json(body, 200, { "cache-control": "no-store" });
  /** An engine refusal in the page's words: its code and status. */
  const refusal = (c: Context, error: unknown) => {
    if (error instanceof ValidationError) return apiError(c, 400, error.code ?? "invalid", error.message);
    if (error instanceof ConflictError) return apiError(c, 409, error.code, error.message);
    if (error instanceof NotFoundError) return notFound();
    throw error;
  };
  const wake = () => deps.wakeWorkers?.();
  const markDeps = () => ({
    db,
    blobs: adapters.platformBlobs,
    speech: () => deps.extras?.videoReviews?.engines() ?? [],
    wake,
  });
  /** A short JSON body, capped as a decision's. */
  const jsonBody = async (c: Context) => {
    const body = await decisionBody(c);
    if ("tooLarge" in body) return { tooLarge: true as const };
    if (!("bytes" in body)) return { value: {} as Record<string, unknown> };
    try {
      return { value: JSON.parse(new TextDecoder().decode(body.bytes)) as Record<string, unknown> };
    } catch {
      return { value: {} as Record<string, unknown> };
    }
  };
  const byOf = (value: unknown) =>
    typeof value === "string" ? value.trim().slice(0, PORTAL_CONTACT_NAME_MAX) || null : null;
  const versionOf = (value: unknown) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 ? n : 0;
  };
  const numberOf = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  /** A multipart form, refused past what a request of the page ever holds. */
  const formOf = async (c: Context) => {
    const length = Number(c.req.header("content-length") ?? "0");
    if (length > PORTAL_FORM_BYTES) return null;
    return c.req.parseBody({ all: true });
  };
  const filesOf = async (value: unknown): Promise<ClientFile[]> => {
    const list = Array.isArray(value) ? value : value ? [value] : [];
    const out: ClientFile[] = [];
    for (const one of list) {
      if (!(one instanceof File)) continue;
      if (one.size > CLIENT_ATTACHMENT_BYTES) {
        throw new ValidationError(`"${one.name}" is larger than 10 MB`, "portal.file_too_large");
      }
      out.push({ name: one.name, contentType: one.type, bytes: new Uint8Array(await one.arrayBuffer()) });
    }
    return out;
  };
  const linksOf = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((l): l is string => typeof l === "string").slice(0, 40) : [];
    } catch {
      return value.split(/\n+/).slice(0, 40);
    }
  };

  // The client opened a post: it turns seen, and its notices read.
  app.post("/p/api/:token/posts/:postId/open", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "open");
    if (got.refused) return got.refused;
    const body = await jsonBody(c);
    if ("tooLarge" in body) return apiError(c, 413, "too_large", "Too large");
    try {
      await clientOpenedPost(db, got.client, c.req.param("postId"), byOf(body.value.by));
      return done(c);
    } catch (error) {
      return refusal(c, error);
    }
  });

  // A point marked on a post, kept as a draft: words, a voice note, prints and links.
  app.post("/p/api/:token/posts/:postId/marks", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "mark");
    if (got.refused) return got.refused;
    const form = await formOf(c);
    if (!form) return apiError(c, 413, "too_large", "Too large");
    try {
      const voice = form.voice instanceof File ? form.voice : null;
      if (voice && voice.size > CLIENT_VOICE_BYTES) {
        throw new ValidationError("The recording is too long", "portal.voice_too_long");
      }
      const mark = await addClientMark(markDeps(), got.client, c.req.param("postId"), {
        version: versionOf(form.version),
        page: numberOf(form.page),
        x: numberOf(form.x),
        y: numberOf(form.y),
        atSeconds: numberOf(form.atSeconds),
        text: typeof form.text === "string" ? form.text : "",
        voice: voice
          ? {
              bytes: new Uint8Array(await voice.arrayBuffer()),
              contentType: voice.type,
              seconds: numberOf(form.seconds) ?? 0,
              wave: typeof form.wave === "string" ? form.wave.split(",").map(Number).slice(0, 64) : [],
            }
          : null,
        files: await filesOf(form.files),
        links: linksOf(form.links),
        by: byOf(form.by),
      });
      return done(c, { id: mark.id });
    } catch (error) {
      return refusal(c, error);
    }
  });

  // A draft taken back.
  app.delete("/p/api/:token/marks/:noteId", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "unmark");
    if (got.refused) return got.refused;
    try {
      await removeClientMark({ db, blobs: adapters.platformBlobs }, got.client, c.req.param("noteId"));
      return done(c);
    } catch (error) {
      return refusal(c, error);
    }
  });

  // Every draft of the post's version, sent as one request to whoever holds the post.
  app.post("/p/api/:token/posts/:postId/send", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "send");
    if (got.refused) return got.refused;
    const body = await jsonBody(c);
    if ("tooLarge" in body) return apiError(c, 413, "too_large", "Too large");
    try {
      const sent = await sendClientMarks({ db, wake }, got.client, c.req.param("postId"), byOf(body.value.by));
      await syncPortalTask(got.client, c.req.param("postId"));
      return done(c, { sent });
    } catch (error) {
      return refusal(c, error);
    }
  });

  // A general request, with no point marked: words, prints and links, sent at once.
  app.post("/p/api/:token/posts/:postId/request", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "request");
    if (got.refused) return got.refused;
    const form = await formOf(c);
    if (!form) return apiError(c, 413, "too_large", "Too large");
    try {
      const files = await filesOf(form.files);
      if (files.length > CLIENT_REQUEST_ATTACHMENTS) {
        throw new ValidationError(`At most ${CLIENT_REQUEST_ATTACHMENTS} files`, "portal.too_many_files");
      }
      const sent = await clientGeneralRequest(markDeps(), got.client, c.req.param("postId"), {
        version: versionOf(form.version),
        text: typeof form.text === "string" ? form.text : "",
        files,
        links: linksOf(form.links),
        by: byOf(form.by),
      });
      await syncPortalTask(got.client, c.req.param("postId"));
      return done(c, { sent });
    } catch (error) {
      return refusal(c, error);
    }
  });

  // The client approves the version on screen.
  app.post("/p/api/:token/posts/:postId/approve", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "approve");
    if (got.refused) return got.refused;
    const body = await jsonBody(c);
    if ("tooLarge" in body) return apiError(c, 413, "too_large", "Too large");
    try {
      const result = await clientApprove({ db, wake }, got.client, c.req.param("postId"), {
        version: versionOf(body.value.version),
        by: byOf(body.value.by),
        text: typeof body.value.text === "string" ? body.value.text.slice(0, CLIENT_NOTE_MAX) : undefined,
      });
      await syncPortalTask(got.client, c.req.param("postId"));
      return done(c, result);
    } catch (error) {
      return refusal(c, error);
    }
  });

  // The client read notices: some by id, or all.
  app.post("/p/api/:token/notices/read", async (c) => {
    const got = await clientOf(c, PORTAL_DECISION_PER_IP, "notices");
    if (got.refused) return got.refused;
    const body = await jsonBody(c);
    if ("tooLarge" in body) return apiError(c, 413, "too_large", "Too large");
    const ids = Array.isArray(body.value.ids) ? body.value.ids.filter((i): i is string => typeof i === "string") : [];
    await clientReadNotices(db, got.client, body.value.all === true ? "all" : ids);
    return done(c);
  });

  // A voice note or a print of the client's own marks.
  app.get("/p/api/:token/marks/:noteId/files/:fileId", async (c) => {
    const got = await clientOf(c, PORTAL_FILE_PER_IP, "markfile");
    if (got.refused) return got.refused;
    const fileId = c.req.param("fileId");
    if (fileId !== "voice" && !z.string().uuid().safeParse(fileId).success) return notFound();
    const file = await clientNoteFile({ db, blobs: adapters.platformBlobs }, got.client, c.req.param("noteId"), fileId);
    if (!file) return notFound();
    return new Response(file.body as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": file.contentType,
        "content-length": String(file.body.length),
        "cache-control": "private, max-age=3600",
        "content-disposition": contentDisposition(file.name),
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
      },
    });
  });

  // A post's final files: one file as it is, a carousel's slides in one zip.
  app.get("/p/api/:token/posts/:postId/download", async (c) => {
    const got = await clientOf(c, PORTAL_FILE_PER_IP, "download");
    if (got.refused) return got.refused;
    try {
      const file = await clientDownload({ db, blobs: adapters.platformBlobs }, got.client, c.req.param("postId"));
      return new Response(file.body as Uint8Array<ArrayBuffer>, {
        headers: {
          "content-type": file.contentType,
          "content-length": String(file.body.length),
          "cache-control": "no-store",
          "content-disposition": contentDisposition(file.name).replace(/^inline/, "attachment"),
          "x-content-type-options": "nosniff",
          "x-robots-tag": "noindex",
        },
      });
    } catch (error) {
      return refusal(c, error);
    }
  });

  /** The post's task follows the client's answer at once (in_progress on a change, in_review on approval). */
  const syncPortalTask = async (client: { orgId: string; client: string }, postId: string) => {
    if (!adapters.approvalPortal) return;
    await syncPortalTaskForItem({ db, pubsub: adapters.pubsub, log: deps.log }, adapters.approvalPortal, client.orgId, {
      client: client.client,
      itemId: postId,
    }).catch(() => undefined);
  };

  // A client's logo, for its own page: the same token, and only the client's own file.
  app.get("/p/api/:token/logo", async (c) => {
    if (!TOKEN.safeParse(c.req.param("token")).success) return notFound();
    if (await limited(c, PORTAL_FILE_PER_IP, "logo")) return apiError(c, 429, "rate_limited", "Slow down");
    const client = await portalClientOfToken(db, c.req.param("token"), config.AGENTES_SECRET);
    if (!client?.logo) return notFound();
    if (await closed(client.orgId)) return notFound();
    // The logo is kept in the workspace's own bucket, under the same key the members' route reads (`portalLogoPath`).
    const object = await adapters.platformBlobs.get(portalLogoKeyOf(client.orgId, client.client, client.logo));
    if (!object) return notFound();
    return new Response(object.body as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": object.contentType,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
      },
    });
  });
}
