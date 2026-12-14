/**
 * Uploads recorded SFX & music from a `.tar.gz` pack (made by `build-sony-craft.ts --sfx-out`) or a directory
 * (`index.json` + `sfx/` / `music/`, or built on the fly via `audio-bank:build`) to an S3-compatible bucket such as
 * HostHatch Storage VM (Garage with `pathStyle: true`):
 *
 *   bun run audio-bank:upload --tar .doug-texts/sony-sfx-pack.tar.gz --endpoint https://... --bucket doug-audio-bank
 *   bun run audio-bank:upload --dir /path/to/audio-bank --endpoint https://... --bucket doug-audio-bank [--skip-existing]
 *
 * Credentials come from `--access-key` / `--secret-key` or `SONY_AUDIO_BANK_S3_ACCESS_KEY_ID` /
 * `SONY_AUDIO_BANK_S3_SECRET_ACCESS_KEY`. Never logs secrets.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { createS3BlobStore } from "../packages/adapters/src/s3";
import { buildAudioBankIndex } from "../packages/engine/scripts/audio-bank-build";
import { type AudioBankIndex, parseAudioBankIndex } from "../packages/engine/src/video-audio-bank";

const CONTENT_TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".json": "application/json; charset=utf-8",
};

function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env) {
  const flags: Record<string, string> = {};
  let skipExisting = false;
  let noProbe = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--skip-existing") skipExisting = true;
    else if (a === "--no-probe") noProbe = true;
    else if (a.startsWith("--")) {
      const k = a.slice(2);
      const eq = k.indexOf("=");
      if (eq >= 0) flags[k.slice(0, eq)] = k.slice(eq + 1);
      else flags[k] = argv[++i] ?? "";
    }
  }
  return {
    tar: flags.tar,
    dir: flags.dir,
    endpoint: flags.endpoint || env.SONY_AUDIO_BANK_S3_ENDPOINT || env.STORAGE_HOST_ENDPOINT || "",
    region: flags.region || env.SONY_AUDIO_BANK_S3_REGION || env.STORAGE_HOST_REGION || "garage",
    bucket: flags.bucket || env.SONY_AUDIO_BANK_S3_BUCKET || "",
    accessKeyId: flags["access-key"] || env.SONY_AUDIO_BANK_S3_ACCESS_KEY_ID || "",
    secretAccessKey: flags["secret-key"] || env.SONY_AUDIO_BANK_S3_SECRET_ACCESS_KEY || "",
    license: flags.license,
    skipExisting,
    noProbe,
  };
}

async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++] as T;
      await worker(item);
    }
  });
  await Promise.all(workers);
}

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  if ((!opts.tar && !opts.dir) || !opts.endpoint || !opts.bucket || !opts.accessKeyId || !opts.secretAccessKey) {
    console.error(
      "usage: bun run audio-bank:upload (--tar <pack.tar.gz> | --dir <folder>) --endpoint <https://...> --bucket <name> [--region garage] [--access-key <id>] [--secret-key <secret>] [--skip-existing]",
    );
    process.exit(2);
  }

  let tempRoot: string | null = null;
  try {
    let root: string;
    if (opts.tar) {
      const tarPath = resolve(opts.tar);
      if (!existsSync(tarPath)) throw new Error(`missing tar archive: ${tarPath}`);
      tempRoot = mkdtempSync(join(tmpdir(), "audio-bank-upload-"));
      const extracted = Bun.spawnSync(["tar", "-xzf", tarPath, "-C", tempRoot]);
      if (extracted.exitCode !== 0) throw new Error(`tar extract failed: ${extracted.stderr.toString()}`);
      root = tempRoot;
    } else {
      root = resolve(opts.dir as string);
    }

    const indexPath = join(root, "index.json");
    let index: AudioBankIndex;
    if (existsSync(indexPath)) {
      index = parseAudioBankIndex(JSON.parse(readFileSync(indexPath, "utf8")));
    } else {
      index = buildAudioBankIndex(root, { license: opts.license, probe: !opts.noProbe, out: indexPath });
      writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`);
    }

    const store = createS3BlobStore({
      endpoint: opts.endpoint,
      region: opts.region,
      bucket: opts.bucket,
      accessKeyId: opts.accessKeyId,
      secretAccessKey: opts.secretAccessKey,
      pathStyle: true,
    });

    const existing = opts.skipExisting ? new Set(await store.list("", 1000)) : new Set<string>();
    let uploaded = 0;
    let skipped = 0;

    await runPool(index.entries, 6, async (entry) => {
      if (opts.skipExisting && existing.has(entry.path)) {
        skipped++;
        return;
      }
      const fullPath = join(root, entry.path);
      const bytes = new Uint8Array(readFileSync(fullPath));
      const contentType = CONTENT_TYPES[extname(entry.path).toLowerCase()] ?? "application/octet-stream";
      await store.put(entry.path, bytes, { contentType });
      uploaded++;
    });

    const indexBytes = new Uint8Array(readFileSync(indexPath));
    const indexSha = createHash("sha256").update(indexBytes).digest("hex");
    await store.put("index.json", indexBytes, { contentType: "application/json; charset=utf-8" });

    console.log(
      JSON.stringify(
        {
          bucket: opts.bucket,
          totalEntries: index.entries.length,
          uploaded,
          skipped,
          indexSha256: indexSha,
        },
        null,
        2,
      ),
    );
  } finally {
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }
}
