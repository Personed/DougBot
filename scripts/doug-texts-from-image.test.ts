import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealHouseBundle } from "../packages/engine/src/doug-team/sealed-bundle";
import { IN_LAYER, LARGEST_LAYER, layersToSearch, linuxManifest, parseImage } from "./doug-texts-from-image";
import { shipDougTexts } from "./native-package";

const KEY = "ab".repeat(32);

describe("the published image's sealed texts", () => {
  test("an image is read in its parts, with its registry", () => {
    expect(parseImage("ghcr.io/TALOSAPP/talos:latest")).toEqual({
      registry: "ghcr.io",
      repository: "talosapp/talos",
      reference: "latest",
    });
    expect(parseImage("ghcr.io/a/b").reference).toBe("latest");
    const digest = `sha256:${"0".repeat(64)}`;
    expect(parseImage(`ghcr.io/a/b:1.0@${digest}`).reference).toBe(digest);
    expect(() => parseImage("talos:latest")).toThrow();
  });

  test("an index gives its Linux manifest, a single manifest none", () => {
    const index = {
      manifests: [
        { digest: "sha256:att", size: 1, platform: { os: "unknown", architecture: "unknown" } },
        { digest: "sha256:amd", size: 1, platform: { os: "linux", architecture: "amd64" } },
      ],
    };
    expect(linuxManifest(index)).toBe("sha256:amd");
    expect(linuxManifest({})).toBeNull();
    expect(() => linuxManifest({ manifests: [index.manifests[0] as never] })).toThrow();
  });

  test("layers are searched from the last, the large ones skipped", () => {
    const layers = [
      { digest: "a", size: 10 },
      { digest: "b", size: LARGEST_LAYER + 1 },
      { digest: "c", size: 20 },
    ];
    expect(layersToSearch({ layers }).map((l) => l.digest)).toEqual(["c", "a"]);
    expect(IN_LAYER).toBe("usr/local/share/talos/doug-team-texts.enc");
  });
});

describe("the native folders", () => {
  test("only a sealed bundle ships, beside the server's lib/", () => {
    const dir = mkdtempSync(join(tmpdir(), "ship-texts-"));
    try {
      const server = join(dir, "server");
      mkdirSync(server);
      expect(shipDougTexts(server, join(dir, "none.enc"))).toMatch(/^no Doug team/);
      const plain = join(dir, "plain.enc");
      writeFileSync(plain, JSON.stringify({ agents: {}, skills: {} }));
      expect(() => shipDougTexts(server, plain)).toThrow(/not a sealed/);
      const sealed = join(dir, "texts.enc");
      writeFileSync(sealed, sealHouseBundle({ agents: { a: "x" }, skills: {} }, KEY));
      expect(shipDougTexts(server, sealed)).toMatch(/shipped sealed/);
      expect(Bun.file(join(server, "doug-team-texts.enc")).size).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
