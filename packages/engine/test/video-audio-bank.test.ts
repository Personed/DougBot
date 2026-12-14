import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import { buildAudioBankIndex, inferCategory, inferGainDb, readWav } from "../scripts/audio-bank-build";
import {
  type AudioBankIndex,
  createAudioBank,
  createVideoAudioBankToolSource,
  parseAudioBankIndex,
  SEARCH_AUDIO_BANK_TOOL,
  searchAudioBank,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/*
 * The house's audio bank (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): an index of recorded effects
 * and tracks, read from a folder or an HTTPS storage machine, searched by `search_audio_bank`, and made by
 * `audio-bank-build.ts`.
 */

const dirs: string[] = [];
let f: Fixture | undefined;
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  const current = f;
  f = undefined;
  await current?.close();
});

const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "audio-bank-"));
  dirs.push(d);
  return d;
};

/** A 16-bit mono PCM WAV of `ms` of silence with one loud sample at `peakMs`: a test fixture, never a sound used. */
function wav(ms: number, peakMs: number, rate = 8000) {
  const frames = Math.round((ms / 1000) * rate);
  const bytes = new Uint8Array(44 + frames * 2);
  const v = new DataView(bytes.buffer);
  const put = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  put(0, "RIFF");
  v.setUint32(4, 36 + frames * 2, true);
  put(8, "WAVE");
  put(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  put(36, "data");
  v.setUint32(40, frames * 2, true);
  v.setInt16(44 + Math.round((peakMs / 1000) * rate) * 2, 30_000, true);
  return bytes;
}

function writeAt(root: string, rel: string, data: Uint8Array | string) {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, data);
}

/** A bank's folder: two effects, a copy of one, a track and an older library index. */
function bankFolder() {
  const root = tempDir();
  writeAt(root, "sfx/impactos/boom_-10db.wav", wav(800, 120));
  writeAt(root, "sfx/transicoes/whoosh-rapido.wav", wav(600, 300));
  writeAt(root, "sfx/copias/boom-copy.wav", wav(800, 120));
  writeAt(root, "sfx/papel/folha.wav", wav(400, 50));
  writeAt(root, "music/tenso/trilha-noturna.wav", wav(2000, 1500));
  writeAt(
    root,
    "sfx_index.json",
    JSON.stringify({ sfx: [{ file: "folha.wav", category: "paper", hit_ms: 42, gain_db: -22, use: "virar página" }] }),
  );
  return root;
}

const ctx = { runId: "run", orgId: "org", agentId: "agent" } as unknown as ToolContext;

async function search(source: ReturnType<typeof createVideoAudioBankToolSource>, input: Record<string, unknown>) {
  const [tool] = await source.tools(ctx);
  if (!tool || tool.name !== SEARCH_AUDIO_BANK_TOOL) throw new Error("no search_audio_bank");
  return tool.execute(input, ctx);
}

describe("audio-bank-build", () => {
  test("indexes sfx/ and music/ once per identical file, with length, hit, category and level", () => {
    const root = bankFolder();
    const index = buildAudioBankIndex(root, { probe: false, baseUrl: "https://audio.example.com/bank" });
    expect(index.entries.map((e) => e.path)).toEqual([
      "sfx/copias/boom-copy.wav",
      "sfx/papel/folha.wav",
      "sfx/transicoes/whoosh-rapido.wav",
      "music/tenso/trilha-noturna.wav",
    ]);
    const [boom, paper, whoosh, track] = index.entries;
    // The copy kept is the first by path; the other is the same recording.
    expect(boom).toMatchObject({ kind: "sfx", category: "impact", durationMs: 800, hitMs: 120, format: "wav" });
    expect(boom?.gainDb).toBe(-10);
    expect(boom?.id).toBe(`sfx-${boom?.sha256.slice(0, 12)}`);
    expect(boom?.url).toBe("https://audio.example.com/bank/sfx/copias/boom-copy.wav");
    // What the older library said wins over what the file shows.
    expect(paper).toMatchObject({ category: "paper", hitMs: 42, gainDb: -22, durationMs: 400 });
    expect(paper?.tags).toContain("virar");
    expect(whoosh).toMatchObject({ category: "whoosh", hitMs: 300 });
    expect(track).toMatchObject({ kind: "music", category: "tenso", mood: "tenso", durationMs: 2000, hitMs: 1500 });
    expect(index.entries.every((e) => e.license === "private")).toBe(true);
    // The same files always give the same index, and it reads back as one.
    expect(buildAudioBankIndex(root, { probe: false, baseUrl: "https://audio.example.com/bank" })).toEqual(index);
    expect(parseAudioBankIndex(JSON.parse(JSON.stringify(index))).entries).toHaveLength(4);
  });

  test("categories and levels from folders and names", () => {
    expect(inferCategory("sfx/Carimbos/x.wav", "sfx")).toBe("stamp");
    expect(inferCategory("sfx/misc/obturador-camera.wav", "sfx")).toBe("shutter");
    expect(inferCategory("sfx/misc/nada.wav", "sfx")).toBe("sfx");
    expect(inferCategory("music/Épico Leve/a.mp3", "music")).toBe("epico-leve");
    expect(inferGainDb("sfx/a/hit_-6db.wav", "impact", "sfx")).toBe(-6);
    expect(inferGainDb("sfx/a/hit.wav", "impact", "sfx")).toBe(-10);
    expect(inferGainDb("music/a/b.wav", "music", "music")).toBe(-18);
    expect(readWav(wav(250, 100))).toEqual({ durationMs: 250, hitMs: 100 });
    expect(readWav(new Uint8Array(10))).toBeNull();
  });
});

describe("search_audio_bank", () => {
  test("a folder's bank: filters, words and the ids already used", async () => {
    const root = bankFolder();
    writeFileSync(join(root, "index.json"), JSON.stringify(buildAudioBankIndex(root, { probe: false })));
    const source = createVideoAudioBankToolSource({ dir: root, offerToAll: true });
    const impacts = await search(source, { kind: "sfx", category: "impact" });
    expect(impacts.isError).toBeFalsy();
    expect(impacts.content).toContain("boom copy");
    expect(impacts.content).toContain("hit 120ms");
    expect(impacts.content).toContain(join(root, "sfx/copias/boom-copy.wav"));
    expect(impacts.content).toContain("Never synthesize");
    expect(impacts.content).toContain("-14 LUFS");

    /** The ids a search returned. */
    const ids = (res: { data?: Record<string, unknown> }) =>
      (res.data?.audioBank as { ids: string[] } | undefined)?.ids;
    const music = await search(source, { kind: "music", query: "noturna" });
    const id = ids(music)?.[0];
    expect(id).toMatch(/^music-/);
    const again = await search(source, { kind: "music", exclude_ids: [id] });
    expect(ids(again)).toEqual([]);
    expect(again.content).toContain("Nothing in the audio bank matches");

    const short = await search(source, { kind: "sfx", max_duration_ms: 500 });
    expect(ids(short)).toHaveLength(1);
  });

  test("an HTTPS bank: through the address guard, with its token, kept for a while", async () => {
    const index: AudioBankIndex = {
      version: 1,
      entries: [
        {
          id: "sfx-riser-1",
          kind: "sfx",
          title: "Riser longo",
          category: "riser",
          tags: ["tensao"],
          durationMs: 3000,
          hitMs: 2900,
          gainDb: -14,
          format: "wav",
          sha256: "a".repeat(64),
          path: "sfx/riser/riser-longo.wav",
          license: "cc0",
        },
        {
          id: "music-1",
          kind: "music",
          title: "Piano quente",
          category: "warm",
          mood: "warm",
          tags: [],
          durationMs: 60_000,
          format: "mp3",
          sha256: "b".repeat(64),
          path: "music/warm/piano.mp3",
          url: "https://cdn.example.com/signed/piano.mp3?sig=1",
          license: "royalty-free",
        },
      ],
    };
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(index), { status: 200 });
    }) as unknown as typeof fetch;
    let now = 1_000;
    const source = createVideoAudioBankToolSource({
      url: "https://audio.example.com/bank",
      token: "s3cret",
      fetch: fetcher,
      resolveHost: async () => ["93.184.216.34"],
      now: () => now,
      offerToAll: true,
    });
    const risers = await search(source, { category: "riser" });
    expect(risers.content).toContain("https://audio.example.com/bank/sfx/riser/riser-longo.wav");
    expect(risers.content).toContain("license cc0");
    expect(calls[0]?.url).toBe("https://audio.example.com/bank/index.json");
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer s3cret");
    expect(calls[0]?.init?.redirect).toBe("error");
    // The token never reaches the agent.
    expect(JSON.stringify(risers)).not.toContain("s3cret");

    const warm = await search(source, { mood: "warm" });
    expect(warm.content).toContain("https://cdn.example.com/signed/piano.mp3?sig=1");
    expect(calls).toHaveLength(1);
    now += 6 * 60 * 1000;
    await search(source, { kind: "music" });
    expect(calls).toHaveLength(2);
  });

  test("an internal address is never read, and the agent hears where real sounds come from", async () => {
    const fetcher = (async () => new Response("{}")) as unknown as typeof fetch;
    const source = createVideoAudioBankToolSource({
      url: "https://bank.internal/",
      fetch: fetcher,
      offerToAll: true,
    });
    const res = await search(source, {});
    expect(res.content).toContain("can't be read now");
    expect(res.content).toContain("Epidemic Sound MCP");
  });

  test("with no bank: the waterfall, the services to connect and the mix levels, never code-made sound", async () => {
    const res = await search(createVideoAudioBankToolSource({ offerToAll: true }), { kind: "sfx" });
    expect(res.isError).toBeFalsy();
    for (const said of [
      "No audio bank is set",
      "Never synthesize",
      "Epidemic Sound MCP",
      "ElevenLabs MCP",
      "SONY_AUDIO_BANK_URL",
      "SONY_AUDIO_BANK_DIR",
      "CC0",
      "-14 LUFS",
      "-16 LUFS",
      "whoosh",
    ])
      expect(res.content).toContain(said);
    expect(res.data).toMatchObject({ audioBank: { configured: false } });
  });

  test("searching works the same in code", () => {
    const index = parseAudioBankIndex({
      entries: [
        {
          id: "a",
          kind: "sfx",
          title: "Pop curto",
          category: "pop",
          tags: [],
          durationMs: 100,
          format: "wav",
          sha256: "c".repeat(64),
          path: "sfx/pop/a.wav",
          license: "cc0",
        },
        {
          id: "bad",
          kind: "sfx",
          title: "Fora",
          category: "pop",
          tags: [],
          durationMs: 100,
          format: "wav",
          sha256: "d".repeat(64),
          path: "../fora.wav",
          license: "cc0",
        },
      ],
    });
    // An entry that points outside its bank is left out.
    expect(index.entries.map((e) => e.id)).toEqual(["a"]);
    expect(searchAudioBank(index, { query: "pop" }).map((e) => e.id)).toEqual(["a"]);
    expect(searchAudioBank(index, { query: "trovão" })).toEqual([]);
    expect(createAudioBank({}).source).toBeNull();
  });

  test("custom searcher (S3 or relay): returns hits and falls back cleanly on error", async () => {
    const ok = createVideoAudioBankToolSource({
      offerToAll: true,
      search: async (q) => ({
        source: "relay",
        total: 10,
        hits: [
          {
            id: "sfx-whoosh-1",
            kind: "sfx",
            title: `Whoosh ${q.query ?? ""}`.trim(),
            category: "whoosh",
            tags: ["transicao"],
            durationMs: 420,
            hitMs: 180,
            gainDb: -14,
            format: "wav",
            license: "private",
            url: "https://storage.example/doug-audio-bank/sfx/whoosh.wav?X-Amz-Signature=abc",
          },
        ],
      }),
    });
    const hit = await search(ok, { kind: "sfx", query: "whip" });
    expect(hit.content).toContain("Whoosh whip");
    expect(hit.content).toContain("https://storage.example/doug-audio-bank/sfx/whoosh.wav?X-Amz-Signature=abc");
    expect(hit.data).toMatchObject({ audioBank: { configured: true, source: "relay", ids: ["sfx-whoosh-1"] } });

    const broken = createVideoAudioBankToolSource({
      offerToAll: true,
      search: async () => {
        throw new Error("relay unreachable");
      },
    });
    const fallback = await search(broken, { kind: "sfx" });
    expect(fallback.content).toContain("can't be read now");
    expect(fallback.data).toMatchObject({ audioBank: { configured: false } });
  });

  test("offered to the video editor and to agents with the sound skill, not to every agent", async () => {
    f = await setup();
    const runCtx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, runId: "r" } as unknown as ToolContext;
    const source = createVideoAudioBankToolSource({});
    expect(await source.tools(runCtx)).toEqual([]);
    await f.db.update(schema.agents).set({ houseTemplate: "sony" }).where(eq(schema.agents.id, f.agent.id));
    expect((await source.tools(runCtx)).map((t) => t.name)).toEqual([SEARCH_AUDIO_BANK_TOOL]);
  });
});
