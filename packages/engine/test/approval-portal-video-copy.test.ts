import { describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { type BlobStore, PORTAL_FILE_BYTES, type VideoCopies } from "@talos/adapters";
import { type ArtifactDeps, PORTAL_VIDEO_COPY_FROM, portalFileBytes, ValidationError } from "../src";

// A large video goes to the approval portal as its post copy, made from disk and kept beside its bytes; a small file
// or a picture goes as it is (docs/adr/doug-0012-editor-delivery.md, the copy the review's send makes).

function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  const store = {
    put: async (key: string, body: Uint8Array) => {
      objects.set(key, body);
    },
    get: async (key: string) => {
      const body = objects.get(key);
      return body ? { body, contentType: "application/octet-stream" } : null;
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
  } as unknown as BlobStore;
  const deps = { blobs: { forConfig: async () => store } } as unknown as ArtifactDeps;
  return { objects, deps };
}

/** A fake ffmpeg: writes "light:" and the input's bytes, counting its calls. */
function fakeCopies() {
  const calls: string[] = [];
  const copies: VideoCopies = async (kind, input, output) => {
    calls.push(kind);
    await writeFile(output, `light:${await readFile(input, "utf8")}`);
  };
  return { calls, copies };
}

const big = PORTAL_VIDEO_COPY_FROM + 1;

describe("a file on its way to the portal", () => {
  test("a large video goes as its post copy, made once and kept", async () => {
    const { objects, deps } = memoryStore();
    objects.set("k", new TextEncoder().encode("master"));
    const { calls, copies } = fakeCopies();
    const stored = { name: "Tour Visita.mov", storageConfigId: null, blobKey: "k", size: big };
    const sent = await portalFileBytes(deps, "org", stored, copies);
    expect(sent.name).toBe("Tour Visita.mp4");
    expect(new TextDecoder().decode(sent.bytes)).toBe("light:master");
    expect(objects.has("k.post.mp4")).toBe(true);
    // A second send takes the kept copy: ffmpeg runs once.
    const again = await portalFileBytes(deps, "org", stored, copies);
    expect(new TextDecoder().decode(again.bytes)).toBe("light:master");
    expect(calls).toEqual(["post"]);
  });

  test("a small video and a picture go as they are", async () => {
    const { objects, deps } = memoryStore();
    objects.set("v", new TextEncoder().encode("small"));
    objects.set("p", new TextEncoder().encode("cover"));
    const { calls, copies } = fakeCopies();
    const video = await portalFileBytes(
      deps,
      "org",
      { name: "a.mp4", storageConfigId: null, blobKey: "v", size: 5 },
      copies,
    );
    const cover = await portalFileBytes(
      deps,
      "org",
      { name: "capa.png", storageConfigId: null, blobKey: "p", size: big },
      copies,
    );
    expect(new TextDecoder().decode(video.bytes)).toBe("small");
    expect(cover.name).toBe("capa.png");
    expect(calls).toEqual([]);
  });

  test("a copy that fails sends the original when the portal takes it, else says why", async () => {
    const { objects, deps } = memoryStore();
    objects.set("k", new TextEncoder().encode("master"));
    const broken: VideoCopies = async () => {
      throw new Error("ffmpeg ended with 1");
    };
    const sent = await portalFileBytes(
      deps,
      "org",
      { name: "r.mp4", storageConfigId: null, blobKey: "k", size: big },
      broken,
    );
    expect(new TextDecoder().decode(sent.bytes)).toBe("master");
    const huge = { name: "r.mp4", storageConfigId: null, blobKey: "k", size: PORTAL_FILE_BYTES + 1 };
    await expect(portalFileBytes(deps, "org", huge, broken)).rejects.toBeInstanceOf(ValidationError);
    await expect(portalFileBytes(deps, "org", huge, null)).rejects.toBeInstanceOf(ValidationError);
  });
});
