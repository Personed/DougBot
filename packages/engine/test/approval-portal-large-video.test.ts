import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  type ApprovalPortal,
  type BlobStore,
  createBridgeApprovalPortal,
  createFakeApprovalPortal,
  createMemoryBlobStore,
  createS3BlobStore,
  PORTAL_FILE_BYTES,
  type PortalItem,
  type S3Fetch,
  StorageError,
  singleStoreResolver,
} from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  agentPortalReader,
  createArtifact,
  createEmbeddedApprovalPortal,
  createFileArtifact,
  createIssue,
  decideVideoReview,
  openTaskConversation,
  personPortalReader,
  runEditorSend,
  sendForApproval,
  sendNewVersion,
  submitEditorVideo,
  type VideoReviewDeps,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * Large videos sent to the approval portal (up to 512 MiB) must stream from object storage straight to the bridge
 * instead of reading the whole file with S3's 15 s `get()` timeout or holding hundreds of MB in memory.
 */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Wraps an S3 fake fetch so GET responses send headers at once, then drip the body over `bodyDelayMs`. */
function slowBodyS3Fetch(base: S3Fetch, bodyDelayMs: number): S3Fetch {
  return async (url, init) => {
    const res = await base(url, init);
    if (init.method !== "GET" || !res.ok) return res;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const mid = Math.max(1, Math.floor(bytes.byteLength / 2));
    const signal = init.signal;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          controller.enqueue(bytes.subarray(0, mid));
          await new Promise<void>((resolve, reject) => {
            if (signal?.aborted)
              return reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
            const onAbort = () => {
              clearTimeout(t);
              reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
            };
            const t = setTimeout(() => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            }, bodyDelayMs);
            signal?.addEventListener("abort", onAbort, { once: true });
          });
          controller.enqueue(bytes.subarray(mid));
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
    return new Response(stream, { status: res.status, headers: res.headers });
  };
}

/** A real local HTTP server speaking the bridge's `/v1/arquivos`, `/v1/subir`, `/v1/itens/.../versao`, `/v1/itens`. */
function startBridgeServer(seedItems: Record<string, unknown>[] = []) {
  const uploaded: { name: string; contentLength: string | null; transferEncoding: string | null; bytes: Uint8Array }[] =
    [];
  const sends: Record<string, unknown>[] = [];
  const versions: Record<string, unknown>[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname === "/v1/arquivos") {
        // Mirrors ponte.py `receber_arquivo`: Content-Length is mandatory and chunked bodies fail.
        const cl = req.headers.get("content-length");
        const te = req.headers.get("transfer-encoding");
        if (!cl || Number(cl) <= 0) {
          return Response.json({ erro: "arquivo vazio" }, { status: 400 });
        }
        const bytes = new Uint8Array(await req.arrayBuffer());
        const id = `f${String(uploaded.length + 1).padStart(12, "0")}`;
        uploaded.push({
          name: url.searchParams.get("nome") ?? "",
          contentLength: cl,
          transferEncoding: te,
          bytes,
        });
        return Response.json({ arquivo: id, nome: url.searchParams.get("nome"), bytes: bytes.byteLength });
      }
      if (req.method === "POST" && url.pathname === "/v1/subir") {
        const body = (await req.json()) as Record<string, unknown>;
        sends.push(body);
        // The post now is at the portal, as a send's check reads it back (portal-send-verify).
        if (!seedItems.some((i) => i.id === "up-12345678")) {
          seedItems.push({
            id: "up-12345678",
            tenant: body.tenant,
            titulo: body.titulo ?? "Reel",
            tipo: body.tipo ?? "reel",
            status: "enviado",
            versao: 1,
            midias: Array.isArray(body.arquivos) ? body.arquivos.length : 1,
            video: true,
            link: `https://portal.example/portal/i/${String(body.tenant)}/up-12345678`,
          });
        }
        return Response.json(
          {
            trabalho: {
              id: "job-1",
              estado: "pronto",
              tenant: body.tenant,
              item: "up-12345678",
              titulo: body.titulo ?? "Reel",
              pendencias: [],
              link: `https://portal.example/portal/i/${String(body.tenant)}/up-12345678`,
            },
          },
          { status: 202 },
        );
      }
      if (req.method === "GET" && url.pathname === "/v1/itens") {
        return Response.json({ itens: seedItems, desatualizado: false, lido_em: "2026-11-30T11:00:00Z" });
      }
      if (req.method === "GET" && url.pathname === "/v1/cartoes") {
        return Response.json({ cartoes: [] });
      }
      if (req.method === "POST" && url.pathname.endsWith("/versao")) {
        const body = (await req.json()) as Record<string, unknown>;
        versions.push(body);
        return Response.json(
          {
            trabalho: {
              id: "job-v2",
              estado: "pronto",
              tenant: "aurora",
              item: "up-99999999",
              titulo: "Reel",
              pendencias: [],
              link: "https://portal.example/portal/i/aurora/up-99999999",
            },
          },
          { status: 202 },
        );
      }
      return Response.json({ erro: "not found" }, { status: 404 });
    },
  });
  return { server, uploaded, sends, versions };
}

describe("large video uploads to approval portal", () => {
  test("agentPortalReader and personPortalReader stream slow S3 videos to the bridge without hitting S3's short get() timeout", async () => {
    f = await setup();
    const s3Settings = {
      endpoint: "https://s3.example.com",
      region: "us-east-1",
      bucket: "acme-files",
      pathStyle: true,
      accessKeyId: "AKIATEST",
      secretAccessKey: "secret-test-key-123456",
    };
    const s3 = createS3BlobStore(s3Settings, {
      fetch: slowBodyS3Fetch(f.s3.fetch, 140),
      timeoutMs: 60,
    });
    let getCalls = 0;
    let streamCalls = 0;
    const tracked: BlobStore = {
      ...s3,
      async get(key) {
        getCalls++;
        return s3.get(key);
      },
      async stream(key) {
        streamCalls++;
        return s3.stream ? s3.stream(key) : null;
      },
    };
    const artifactDeps = { ...f.artifactDeps, blobs: singleStoreResolver(tracked) };
    const videoBytes = new Uint8Array(64 * 1024);
    for (let i = 0; i < videoBytes.length; i++) videoBytes[i] = i % 251;
    const coverBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

    const video = await createFileArtifact(artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Tour Visita.mp4",
      name: "Tour Visita.mp4",
      bytes: videoBytes,
      contentType: "video/mp4",
      channelId: f.general.id,
    });
    const cover = await createFileArtifact(artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "capa-v4.png",
      name: "capa-v4.png",
      bytes: coverBytes,
      contentType: "image/png",
      channelId: f.general.id,
    });

    const bridge = startBridgeServer([
      {
        id: "up-99999999",
        tenant: "aurora",
        titulo: "Tour virtual",
        tipo: "reel",
        status: "ajuste_pedido",
        versao: 1,
        midias: 1,
        video: true,
        link: "https://portal.example/portal/i/aurora/up-99999999",
      },
    ]);
    try {
      const portal = createBridgeApprovalPortal({ url: bridge.server.url.origin, token: "tok" });
      const agentActor = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };

      // 1) Agent sendForApproval (video + cover)
      const job = await sendForApproval(portal, agentPortalReader(artifactDeps, agentActor, f.org.id), {
        client: "aurora",
        type: "reel",
        artifactIds: [video.id],
        coverArtifactId: cover.id,
        title: "Tour virtual · Casa Ipê",
        editor: "diego",
      });
      expect(job.state).toBe("done");
      expect(bridge.uploaded).toHaveLength(2);
      const first = bridge.uploaded[0];
      const second = bridge.uploaded[1];
      expect(first?.name).toBe("Tour Visita.mp4");
      expect(first?.contentLength).toBe(String(videoBytes.byteLength));
      expect(first?.transferEncoding).toBeNull();
      expect(first && sha256(first.bytes)).toBe(sha256(videoBytes));
      expect(second && sha256(second.bytes)).toBe(sha256(coverBytes));
      expect(getCalls).toBe(0);
      expect(streamCalls).toBe(2);

      // 2) Person sendForApproval (UI upload path)
      const job2 = await sendForApproval(portal, personPortalReader(artifactDeps, f.owner.id, f.org.id), {
        client: "aurora",
        type: "reel",
        artifactIds: [video.id],
        title: "Tour virtual (UI)",
      });
      expect(job2.state).toBe("done");
      expect(bridge.uploaded).toHaveLength(3);
      const third = bridge.uploaded[2];
      expect(third && sha256(third.bytes)).toBe(sha256(videoBytes));
      expect(getCalls).toBe(0);
      expect(streamCalls).toBe(3);

      // 3) Agent sendNewVersion
      const job3 = await sendNewVersion(portal, agentPortalReader(artifactDeps, agentActor, f.org.id), {
        client: "aurora",
        item: "up-99999999",
        artifactIds: [video.id],
        note: "Ajuste feito",
      });
      expect(job3.state).toBe("done");
      expect(bridge.uploaded).toHaveLength(4);
      const fourth = bridge.uploaded[3];
      expect(fourth && sha256(fourth.bytes)).toBe(sha256(videoBytes));
      expect(getCalls).toBe(0);
      expect(streamCalls).toBe(4);
    } finally {
      bridge.server.stop(true);
    }
  });

  test("sendForApproval and sendNewVersion reject oversized files and check access on all files before opening any stream", async () => {
    const post: PortalItem = {
      client: "aurora",
      id: "up-2",
      title: "Reel",
      type: "reel",
      status: "adjust_requested",
      scheduledFor: null,
      publishedAt: null,
      createdAt: null,
      updatedAt: null,
      editor: null,
      caption: "",
      files: 1,
      video: true,
      version: 1,
      missing: [],
      released: false,
      lastNote: null,
      postUrl: null,
      link: "https://portal.example/portal/i/aurora/up-2",
    };
    const portal = createFakeApprovalPortal({ items: [post] });
    let opened = 0;
    const reader = async (id: string) => {
      if (id === "forbidden") throw new Error("no access to forbidden");
      if (id === "huge") {
        return {
          name: "huge.mp4",
          size: PORTAL_FILE_BYTES + 1,
          open: async () => {
            opened++;
            return new Uint8Array([1]);
          },
        };
      }
      return {
        name: "ok.mp4",
        size: 4,
        open: async () => {
          opened++;
          return new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new Uint8Array([1, 2, 3, 4]));
              c.close();
            },
          });
        },
      };
    };

    await expect(
      sendForApproval(portal, reader, { client: "aurora", type: "reel", artifactIds: ["huge"] }),
    ).rejects.toThrow("too large to send");
    expect(opened).toBe(0);
    expect(portal.uploads.size).toBe(0);

    await expect(
      sendNewVersion(portal, reader, { client: "aurora", item: "up-2", artifactIds: ["huge"] }),
    ).rejects.toThrow("too large to send");
    expect(opened).toBe(0);

    await expect(
      sendForApproval(portal, reader, { client: "aurora", type: "carousel", artifactIds: ["ok", "forbidden"] }),
    ).rejects.toThrow("no access to forbidden");
    expect(opened).toBe(0);
    expect(portal.uploads.size).toBe(0);
  });

  test("embedded portal uploadStream writes via blobs.putFile without holding the file whole in blobs.put", async () => {
    f = await setup();
    const putKeys: string[] = [];
    const putFileKeys: { key: string; size: number; sha256: string }[] = [];
    const base = createMemoryBlobStore();
    const store: BlobStore = {
      ...base,
      async put(key, body, opts) {
        putKeys.push(key);
        return base.put(key, body, opts);
      },
      async putFile(key, path, opts) {
        putFileKeys.push({ key, size: opts.size, sha256: opts.sha256 });
        if (!base.putFile) throw new Error("missing putFile");
        return base.putFile(key, path, opts);
      },
      async stream(key) {
        const obj = await base.get(key);
        if (!obj) return null;
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(obj.body);
            c.close();
          },
        });
      },
    };
    const artifactDeps = { ...f.artifactDeps, blobs: singleStoreResolver(store) };
    const videoBytes = new Uint8Array(16 * 1024).fill(7);
    const video = await createFileArtifact(artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "reel.mp4",
      name: "reel.mp4",
      bytes: videoBytes,
      contentType: "video/mp4",
      channelId: f.general.id,
    });
    putKeys.length = 0;

    const portal = createEmbeddedApprovalPortal({
      db: f.db,
      blobs: store,
      publicUrl: "https://doug.example",
      secret: "test-secret",
    });
    const agentActor = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const job = await sendForApproval(portal, agentPortalReader(artifactDeps, agentActor, f.org.id), {
      client: "aurora",
      type: "reel",
      artifactIds: [video.id],
      title: "Embedded large reel",
    });
    expect(job.state).toBe("done");
    expect(putKeys).toEqual([]);
    expect(putFileKeys).toHaveLength(1);
    expect(putFileKeys[0]?.size).toBe(videoBytes.byteLength);
    expect(putFileKeys[0]?.sha256).toBe(sha256(videoBytes));
  });

  test("runEditorSend streams a large video without hitting S3's short get() timeout", async () => {
    f = await setup({ rightHand: true });
    const s3 = createS3BlobStore(
      {
        endpoint: "https://s3.example.com",
        region: "us-east-1",
        bucket: "acme-files",
        pathStyle: true,
        accessKeyId: "AKIATEST",
        secretAccessKey: "secret-test-key-123456",
      },
      { fetch: slowBodyS3Fetch(f.s3.fetch, 140), timeoutMs: 60 },
    );
    const artifactDeps = { ...f.artifactDeps, blobs: singleStoreResolver(s3) };
    const editor = await addMember(f.db, f.org.id, "member", "diego");
    await f.db
      .update(schema.organizationMembers)
      .set({ handle: "diego" })
      .where(eq(schema.organizationMembers.userId, editor.id));
    const task = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Tour Casa Ipê",
    });
    await f.db
      .update(schema.issues)
      .set({ source: { type: "portal", client: "aurora", cardId: "card-ipe", synced: { card: { stage: "doing" } } } })
      .where(eq(schema.issues.id, task.id));

    const at = await openTaskConversation(f.db, { type: "person", userId: editor.id }, f.org.id, task.id);
    const videoBytes = new Uint8Array(32 * 1024).fill(9);
    const file = await createFileArtifact(artifactDeps, { type: "person", userId: editor.id }, f.org.id, {
      title: "Tour Visita.mp4",
      name: "Tour Visita.mp4",
      bytes: videoBytes,
      contentType: "video/mp4",
      channelId: at.channelId,
      threadId: at.rootId,
    });

    const bridge = startBridgeServer();
    try {
      const portal = createBridgeApprovalPortal({ url: bridge.server.url.origin, token: "tok" });
      // Wrap cards() so runEditorSend sees the card without needing extra bridge routes.
      const portalWithCard: ApprovalPortal = {
        ...portal,
        cards: async () => [
          {
            id: "card-ipe",
            client: "aurora",
            title: "Tour Casa Ipê",
            type: "reel",
            state: "doing",
            caption: "English caption",
            date: null,
            editor: "diego",
            owner: null,
            note: "",
            files: [],
            produceOn: null,
            list: null,
            order: 1,
            description: "",
            labels: [],
            members: [],
            checklist: [],
            comments: [],
            item: null,
            task: task.id,
            done: false,
            material: false,
            finance: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ],
      };
      const d: VideoReviewDeps = {
        db: f.db,
        pubsub: f.pubsub,
        artifacts: artifactDeps,
        engines: () => [],
        publicUrl: "https://doug.example",
        portal: portalWithCard,
      };
      const sent = await submitEditorVideo(d, editor.id, f.org.id, task.id, { artifactId: file.id });
      await decideVideoReview(d, f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
      await runEditorSend(d, { reviewId: sent.review.id, version: 1, kind: "post", by: f.owner.id });

      expect(bridge.uploaded).toHaveLength(1);
      const uploadedVideo = bridge.uploaded[0];
      expect(uploadedVideo?.contentLength).toBe(String(videoBytes.byteLength));
      expect(uploadedVideo && sha256(uploadedVideo.bytes)).toBe(sha256(videoBytes));
    } finally {
      bridge.server.stop(true);
    }
  });

  test("S3 get() tolerates a slow body download after fast headers, while still failing fast if headers stall", async () => {
    f = await setup();
    const s3Settings = {
      endpoint: "https://s3.example.com",
      region: "us-east-1",
      bucket: "acme-files",
      pathStyle: true,
      accessKeyId: "AKIATEST",
      secretAccessKey: "secret-test-key-123456",
    };
    const body = new Uint8Array(8192).fill(5);
    const slowBodyStore = createS3BlobStore(s3Settings, {
      fetch: slowBodyS3Fetch(f.s3.fetch, 140),
      timeoutMs: 60,
    });
    await slowBodyStore.put("videos/tour.mp4", body, { contentType: "video/mp4" });
    const read = await slowBodyStore.get("videos/tour.mp4");
    expect(read).not.toBeNull();
    expect(read && sha256(read.body)).toBe(sha256(body));

    // If the S3 endpoint itself hangs before sending headers, get() still fails fast with StorageError("network").
    const hangingFetch: S3Fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")), {
          once: true,
        });
      });
    const hangingStore = createS3BlobStore(s3Settings, { fetch: hangingFetch, timeoutMs: 50 });
    const err = await hangingStore.get("videos/tour.mp4").catch((e) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as StorageError).code).toBe("network");
  });

  test("personPortalReader falls back to artifactFile for non-file artifacts, and portals without uploadStream still stream from storage", async () => {
    f = await setup();
    const doc = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Copy",
      content: { kind: "document", markdown: "# Hello" },
      channelId: f.general.id,
    });
    const nonFile = await personPortalReader(f.artifactDeps, f.owner.id, f.org.id)(doc.id);
    expect("bytes" in nonFile).toBe(true);
    if ("bytes" in nonFile) {
      expect(nonFile.name).toEndWith(".docx");
      expect(nonFile.bytes.byteLength).toBeGreaterThan(0);
    }

    // Portal without uploadStream still works with stream-backed readers (fallback reads stream into upload).
    const base = createFakeApprovalPortal();
    const withoutStream: ApprovalPortal = { ...base, uploadStream: undefined };
    const payload = new Uint8Array([10, 20, 30, 40]);
    const job = await sendForApproval(
      withoutStream,
      async () => ({
        name: "clip.mp4",
        size: payload.byteLength,
        open: async () =>
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(payload);
              c.close();
            },
          }),
      }),
      { client: "aurora", type: "reel", artifactIds: ["v1"] },
    );
    expect(job.state).toBe("done");
    expect(base.uploads.size).toBe(1);
    const saved = [...base.uploads.values()][0];
    expect(saved?.bytes).toEqual(payload);

    // Bridge uploadStream cancels stream and refuses > PORTAL_FILE_BYTES before touching the network.
    let fetchCalls = 0;
    const bridge = createBridgeApprovalPortal({
      url: "https://bridge.test",
      token: "tok",
      fetch: (async () => {
        fetchCalls++;
        return new Response("{}");
      }) as unknown as typeof fetch,
    });
    let canceled = false;
    const oversized = new ReadableStream<Uint8Array>({
      cancel() {
        canceled = true;
      },
    });
    expect(bridge.uploadStream).toBeDefined();
    await expect(bridge.uploadStream?.("giant.mp4", oversized, PORTAL_FILE_BYTES + 1)).rejects.toThrow("too large");
    expect(canceled).toBe(true);
    expect(fetchCalls).toBe(0);
  });
});
