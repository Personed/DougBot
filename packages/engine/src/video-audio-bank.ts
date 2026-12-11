import { readFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative } from "node:path";
import { and, type Database, eq, or, schema } from "@talos/db";
import { z } from "zod";
import { getAgentCached } from "./agents";
import { assertPublicHttpsUrl, type ResolveHost } from "./net-guard";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

/**
 * The house's audio bank (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): recorded sound effects and
 * music tracks, listed in one `index.json` (made by `packages/engine/scripts/audio-bank-build.ts`), on a storage machine
 * served over HTTPS (`SONY_AUDIO_BANK_URL`) or in a folder on this server (`SONY_AUDIO_BANK_DIR`). The video editor
 * finds a sound here with `search_audio_bank` after a connected sound service and before searching the web, so every
 * effect in a video is a real recording, never one made in code. With no bank, the tool says where real sounds come
 * from and the mix levels, and nothing else.
 */

/** The kinds of sound effect the bank sorts by (a file's folder or name says which). */
export const AUDIO_BANK_SFX_CATEGORIES = [
  "whoosh",
  "riser",
  "impact",
  "paper",
  "pop",
  "click",
  "glitch",
  "drone",
  "shutter",
  "stamp",
  "ambient",
  "comedy",
] as const;

export type AudioBankSfxCategory = (typeof AUDIO_BANK_SFX_CATEGORIES)[number];

/**
 * Mix levels a finished video meets: loudness and true peak by kind of video, the music bed under a voice, the click
 * of a lettering by style, and where an effect sits against its cut.
 */
export const AUDIO_BANK_MIX_PRESETS = {
  loudness: {
    /** Reels, Shorts, TikTok and ads. */
    social: { integratedLufs: -14, truePeakDbtp: -1.2 },
    /** Testimonials, interviews and long talks: more room for the voice. */
    testimonial: { integratedLufs: -16, truePeakDbtp: -1.5 },
  },
  /** The music bed against the voice, in dB under it. */
  musicBedDb: { underVoice: -18, betweenPhrases: -12, noVoice: -6 },
  /** A lettering's click, in dB under the voice, by editing style. */
  clickGainDb: { minimal: -26, editorial: -22, energetic: -16 },
  /** An effect's own level when its entry has no `gainDb`, in dB under the voice. */
  sfxGainDb: { soft: -20, accent: -14, hit: -10 },
  /** Where an effect starts: its loudest moment (`hitMs`) lands on the cut or the word, never its file's first sample. */
  hitMs:
    "Start an effect at (cut time - hitMs) so its loudest moment lands on the cut, the word or the visual hit; a riser ends on it, a whoosh peaks on the whip's fastest frame.",
} as const;

/** Sound services worth connecting before anything else: recorded, licensed audio straight from the conversation. */
export const RECOMMENDED_AUDIO_MCPS = [
  {
    id: "epidemic-sound",
    name: "Epidemic Sound MCP",
    gives: "licensed music tracks and recorded sound effects, searched by mood, tempo and length",
    why: "a track no other video of the workspace used, and recorded effects, licensed for social media",
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs MCP",
    gives: "voice-over and sound effects made by its audio model from a description",
    why: "a specific effect the bank lacks, at studio quality, and narration in the client's language",
  },
] as const;

export const AudioBankEntrySchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(["sfx", "music"]),
  title: z.string().min(1).max(300),
  category: z.string().min(1).max(60),
  mood: z.string().max(60).optional(),
  tags: z.array(z.string().max(60)).max(40).default([]),
  durationMs: z.number().int().nonnegative(),
  hitMs: z.number().int().nonnegative().optional(),
  gainDb: z.number().min(-60).max(12).optional(),
  lufs: z.number().min(-70).max(0).optional(),
  format: z.string().min(1).max(10),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  path: z.string().min(1).max(500),
  url: z.string().url().optional(),
  license: z.string().min(1).max(200),
});

export type AudioBankEntry = z.infer<typeof AudioBankEntrySchema>;

export interface AudioBankIndex {
  version: 1;
  generatedAt?: string;
  /** Where the files' relative paths are read from, when the index says. */
  baseUrl?: string;
  entries: AudioBankEntry[];
}

/** The largest index read: far above any bank's, far below a memory problem. */
const MAX_INDEX_BYTES = 16 * 1024 * 1024;
const INDEX_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

/**
 * An index as a bank serves it: `{ entries: [...] }` (or a bare array), each entry checked on its own, so one bad line
 * never hides the rest of the bank.
 */
export function parseAudioBankIndex(raw: unknown): AudioBankIndex {
  const o = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(raw) ? raw : Array.isArray(o.entries) ? o.entries : null;
  if (!list) throw new Error("the audio bank's index has no entries");
  const entries: AudioBankEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const parsed = AudioBankEntrySchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id) || !safeRelativePath(parsed.data.path)) continue;
    seen.add(parsed.data.id);
    entries.push(parsed.data);
  }
  return {
    version: 1,
    ...(typeof o.generatedAt === "string" ? { generatedAt: o.generatedAt } : {}),
    ...(typeof o.baseUrl === "string" ? { baseUrl: o.baseUrl } : {}),
    entries,
  };
}

/** Relative, no `..`, no absolute path: a file of the bank never points outside it. */
function safeRelativePath(path: string) {
  if (!path || isAbsolute(path) || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export interface AudioBankOptions {
  /** `SONY_AUDIO_BANK_URL`: the bank's root (or its `index.json`) over HTTPS. Wins over `dir`. */
  url?: string | undefined;
  /** `SONY_AUDIO_BANK_TOKEN`: sent as a bearer token to `url` only. */
  token?: string | undefined;
  /** `SONY_AUDIO_BANK_DIR`: a folder on this server with `index.json`. */
  dir?: string | undefined;
  resolveHost?: ResolveHost | undefined;
  /** Custom search backend (e.g. S3 bucket on this server, or TALOS's wallet relay on self-host). */
  /** `orgId`: the workspace the agent searches for (the relay asks for one of the installation's workspaces). */
  search?:
    | ((
        query: AudioBankQuery,
        at: { orgId: string },
      ) => Promise<{ hits: AudioBankHit[]; total: number; source: "s3" | "relay" }>)
    | undefined;
  /** Injected in tests. */
  fetch?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
}

/** A found sound, as the agent reads it. */
export interface AudioBankHit {
  id: string;
  kind: "sfx" | "music";
  title: string;
  category: string;
  mood?: string;
  tags: string[];
  durationMs: number;
  hitMs?: number;
  gainDb?: number;
  lufs?: number;
  format: string;
  license: string;
  url?: string;
  localPath?: string;
}

export interface AudioBank {
  /** Where the bank is read from, or null with none set. */
  readonly source: "url" | "dir" | null;
  load(): Promise<AudioBankIndex>;
  /** Where one entry is fetched or opened: an address under the bank's root, or a path in its folder. */
  locate(entry: AudioBankEntry, index: AudioBankIndex): Pick<AudioBankHit, "url" | "localPath">;
}

/** The bank's root with a trailing slash, and its index's address: a `.json` address is the index itself. */
function roots(raw: string) {
  const u = new URL(raw);
  if (u.pathname.endsWith(".json")) {
    const index = u.href;
    u.pathname = u.pathname.replace(/[^/]*$/, "");
    u.search = "";
    return { base: u.href, index };
  }
  if (!u.pathname.endsWith("/")) u.pathname = `${u.pathname}/`;
  return { base: u.href, index: new URL("index.json", u.href).href };
}

export function createAudioBank(opts: AudioBankOptions): AudioBank {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? INDEX_TTL_MS;
  const doFetch = opts.fetch ?? fetch;
  const source: AudioBank["source"] = opts.url ? "url" : opts.dir ? "dir" : null;
  let cached: { at: number; index: AudioBankIndex } | null = null;
  let pending: Promise<AudioBankIndex> | null = null;

  const fromUrl = async (raw: string) => {
    const { index } = roots(raw);
    const checked = await assertPublicHttpsUrl(index, opts.resolveHost);
    const res = await doFetch(checked.href, {
      headers: {
        accept: "application/json",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      // A redirect would carry the token somewhere nobody checked.
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`the audio bank answered ${res.status}`);
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > MAX_INDEX_BYTES) throw new Error("the audio bank's index is too large");
    const text = await res.text();
    if (text.length > MAX_INDEX_BYTES) throw new Error("the audio bank's index is too large");
    return parseAudioBankIndex(JSON.parse(text));
  };

  const fromDir = async (dir: string) => {
    const text = await readFile(join(dir, "index.json"), "utf8");
    if (text.length > MAX_INDEX_BYTES) throw new Error("the audio bank's index is too large");
    return parseAudioBankIndex(JSON.parse(text));
  };

  return {
    source,
    async load() {
      if (cached && now() - cached.at < ttl) return cached.index;
      if (pending) return pending;
      if (!source) throw new Error("no audio bank is set");
      pending = (opts.url ? fromUrl(opts.url) : fromDir(opts.dir as string))
        .then((index) => {
          cached = { at: now(), index };
          return index;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    },
    locate(entry, index) {
      if (entry.url?.startsWith("https://")) return { url: entry.url };
      if (opts.url) {
        const base = index.baseUrl?.startsWith("https://") ? index.baseUrl : roots(opts.url).base;
        return { url: new URL(entry.path, base.endsWith("/") ? base : `${base}/`).href };
      }
      if (opts.dir) {
        const full = normalize(join(opts.dir, entry.path));
        // Checked again here: an index edited by hand never sends anyone out of its folder.
        if (relative(opts.dir, full).startsWith("..")) return {};
        return { localPath: full };
      }
      return {};
    },
  };
}

export interface AudioBankQuery {
  kind?: "sfx" | "music" | "all";
  query?: string;
  category?: string;
  mood?: string;
  maxDurationMs?: number;
  /** Ids already used (a track of an earlier video): never returned, so music isn't repeated. */
  excludeIds?: readonly string[];
  limit?: number;
}

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

const termsOf = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1);

/** The entries a query matches, best first: every filter holds, then the most query words met. */
export function searchAudioBank(index: AudioBankIndex, q: AudioBankQuery): AudioBankEntry[] {
  const kind = q.kind && q.kind !== "all" ? q.kind : null;
  const category = q.category ? fold(q.category.trim()) : null;
  const mood = q.mood ? fold(q.mood.trim()) : null;
  const excluded = new Set(q.excludeIds ?? []);
  const terms = termsOf(q.query ?? "");
  const limit = Math.max(1, Math.min(25, Math.floor(q.limit ?? 8)));
  const scored: { entry: AudioBankEntry; score: number }[] = [];
  for (const entry of index.entries) {
    if (excluded.has(entry.id)) continue;
    if (kind && entry.kind !== kind) continue;
    if (category && fold(entry.category) !== category) continue;
    if (mood && !(entry.mood && fold(entry.mood).includes(mood)) && !entry.tags.some((t) => fold(t) === mood)) continue;
    if (q.maxDurationMs !== undefined && entry.durationMs > q.maxDurationMs) continue;
    let score = 0;
    if (terms.length > 0) {
      const words = new Set(termsOf(`${entry.title} ${entry.category} ${entry.mood ?? ""} ${entry.tags.join(" ")}`));
      for (const t of terms) if (words.has(t) || [...words].some((w) => w.startsWith(t))) score++;
      if (score === 0) continue;
    }
    scored.push({ entry, score });
  }
  scored.sort(
    (a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title) || a.entry.id.localeCompare(b.entry.id),
  );
  return scored.slice(0, limit).map((s) => s.entry);
}

export const SEARCH_AUDIO_BANK_TOOL = "search_audio_bank";

/** The rule every answer of the tool repeats: real recordings only. */
const REAL_AUDIO_ONLY =
  "Never synthesize a sound effect or music in code (numpy, scipy, sox, ffmpeg tones, beeps, sine sweeps or noise whooshes): every effect and track is a real studio recording.";

const WATERFALL = `Where sounds come from, in order: (1) a connected sound service (${RECOMMENDED_AUDIO_MCPS.map((m) => m.name).join(", ")}); (2) this bank, with ${SEARCH_AUDIO_BANK_TOOL}; (3) real recordings you find yourself under CC0 or a royalty-free license that allows this use, keeping each file's source and license.`;

const mixLines = () => {
  const p = AUDIO_BANK_MIX_PRESETS;
  return [
    `Loudness: social ${p.loudness.social.integratedLufs} LUFS (true peak ${p.loudness.social.truePeakDbtp} dBTP), testimonial ${p.loudness.testimonial.integratedLufs} LUFS (true peak ${p.loudness.testimonial.truePeakDbtp} dBTP).`,
    `Music bed: ${p.musicBedDb.underVoice} dB under the voice, ${p.musicBedDb.betweenPhrases} dB between phrases, ${p.musicBedDb.noVoice} dB with no voice.`,
    `Lettering clicks: minimal ${p.clickGainDb.minimal} dB, editorial ${p.clickGainDb.editorial} dB, energetic ${p.clickGainDb.energetic} dB under the voice. Effects with no gainDb: soft ${p.sfxGainDb.soft}, accent ${p.sfxGainDb.accent}, hit ${p.sfxGainDb.hit} dB.`,
    `Timing: ${p.hitMs}`,
  ].join("\n");
};

const mcpLines = () => RECOMMENDED_AUDIO_MCPS.map((m) => `- ${m.name}: ${m.gives}. Worth it for ${m.why}.`).join("\n");

/** Formats an index entry with its resolved URL or local path as a search hit. */
export function toAudioBankHit(e: AudioBankEntry, location: Pick<AudioBankHit, "url" | "localPath">): AudioBankHit {
  return {
    id: e.id,
    kind: e.kind,
    title: e.title,
    category: e.category,
    ...(e.mood ? { mood: e.mood } : {}),
    tags: e.tags,
    durationMs: e.durationMs,
    ...(e.hitMs !== undefined ? { hitMs: e.hitMs } : {}),
    ...(e.gainDb !== undefined ? { gainDb: e.gainDb } : {}),
    ...(e.lufs !== undefined ? { lufs: e.lufs } : {}),
    format: e.format,
    license: e.license,
    ...location,
  };
}

function hitOf(bank: AudioBank, index: AudioBankIndex, e: AudioBankEntry): AudioBankHit {
  return toAudioBankHit(e, bank.locate(e, index));
}

const hitLine = (h: AudioBankHit) =>
  [
    `- ${h.id} | ${h.kind} | ${h.title} | ${h.category}${h.mood ? ` | mood ${h.mood}` : ""}`,
    `${(h.durationMs / 1000).toFixed(2)}s`,
    h.hitMs !== undefined ? `hit ${h.hitMs}ms` : null,
    h.gainDb !== undefined ? `gain ${h.gainDb}dB` : null,
    h.lufs !== undefined ? `${h.lufs} LUFS` : null,
    h.format,
    `license ${h.license}`,
    h.url ?? h.localPath ?? null,
  ]
    .filter(Boolean)
    .join(" | ");

/** What the agent reads with no bank set, or one that can't be reached now. */
function guidance(why: string): ToolOutput {
  return {
    content: [
      why,
      REAL_AUDIO_ONLY,
      WATERFALL,
      `Connect these sound services when they aren't (offer it to the person, with offer_connect_app):\n${mcpLines()}`,
      "A server's owner can also give this tool a bank of its own: SONY_AUDIO_BANK_URL (an https:// storage machine serving index.json from `bun run audio-bank:build`) or SONY_AUDIO_BANK_DIR (a folder on the server).",
      `Effect categories: ${AUDIO_BANK_SFX_CATEGORIES.join(", ")}.`,
      mixLines(),
    ].join("\n\n"),
    data: { audioBank: { configured: false, mcps: RECOMMENDED_AUDIO_MCPS.map((m) => m.id) } },
  };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The video editor and agents that mix sound: the house's `sony`, or an agent with the sound skill on. */
const SOUND_SKILLS = ["som-do-video"];

async function mixesSound(ctx: ToolContext) {
  const agent = await getAgentCached(ctx.db as Database, ctx.orgId, ctx.agentId);
  if (!agent) return false;
  if (agent.houseTemplate === "sony") return true;
  const [skill] = await ctx.db
    .select({ id: schema.skills.id })
    .from(schema.agentSkills)
    .innerJoin(schema.skills, eq(schema.skills.id, schema.agentSkills.skillId))
    .where(
      and(
        eq(schema.agentSkills.orgId, ctx.orgId),
        eq(schema.agentSkills.agentId, ctx.agentId),
        eq(schema.agentSkills.enabled, true),
        or(...SOUND_SKILLS.flatMap((s) => [eq(schema.skills.slug, s), eq(schema.skills.houseSkill, s)])),
      ),
    )
    .limit(1);
  return Boolean(skill);
}

/**
 * `search_audio_bank`: recorded effects and tracks from the house's bank, with the mix levels; with no bank, where real
 * sounds come from. No scope: it reads a list and writes nothing. Offered to the agents that mix a video's sound.
 */
export function createVideoAudioBankToolSource(opts: AudioBankOptions & { offerToAll?: boolean }): ToolSource {
  const bank = createAudioBank(opts);
  const tool: ToolDefinition = {
    name: SEARCH_AUDIO_BANK_TOOL,
    description:
      "Find recorded sound effects and music tracks in the house's audio bank for a video, with each one's length, loudest moment (hitMs), level and license, plus the mix levels to deliver at. Use it for every effect and track after a connected sound service and before searching the web. Pass the ids of tracks earlier videos used in exclude_ids so music never repeats. Never make sounds in code.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["sfx", "music", "all"], description: "Effects, music or both (default all)" },
        query: { type: "string", maxLength: 200, description: "Words to match in titles and tags" },
        category: {
          type: "string",
          maxLength: 60,
          description: `An effect's category: ${AUDIO_BANK_SFX_CATEGORIES.join(", ")}`,
        },
        mood: { type: "string", maxLength: 60, description: "A track's mood (tense, uplifting, warm…)" },
        max_duration_ms: { type: "integer", minimum: 1, description: "Longest length wanted" },
        exclude_ids: {
          type: "array",
          items: { type: "string", maxLength: 200 },
          maxItems: 500,
          description: "Ids already used, never returned",
        },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "How many (default 8)" },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Search the audio bank${str(input.query) ? `: ${str(input.query)}` : ""}` }),
    async execute(input, ctx) {
      const kind = input.kind === "sfx" || input.kind === "music" ? input.kind : "all";
      const q: AudioBankQuery = {
        kind,
        query: str(input.query) || undefined,
        category: str(input.category) || undefined,
        mood: str(input.mood) || undefined,
        maxDurationMs: typeof input.max_duration_ms === "number" ? input.max_duration_ms : undefined,
        excludeIds: Array.isArray(input.exclude_ids) ? input.exclude_ids.map(String) : [],
        limit: typeof input.limit === "number" ? input.limit : undefined,
      };
      let hits: AudioBankHit[];
      let total: number;
      let sourceKind: "url" | "dir" | "s3" | "relay";
      if (bank.source) {
        sourceKind = bank.source;
        let index: AudioBankIndex;
        try {
          index = await bank.load();
        } catch (error) {
          return guidance(
            `The audio bank can't be read now (${error instanceof Error ? error.message : String(error)}).`,
          );
        }
        total = index.entries.length;
        hits = searchAudioBank(index, q).map((e) => hitOf(bank, index, e));
      } else if (opts.search) {
        try {
          const res = await opts.search(q, { orgId: ctx.orgId });
          hits = res.hits;
          total = res.total;
          sourceKind = res.source;
        } catch (error) {
          return guidance(
            `The audio bank can't be read now (${error instanceof Error ? error.message : String(error)}).`,
          );
        }
      } else {
        return guidance("No audio bank is set on this server.");
      }
      const head = hits.length
        ? `${hits.length} from the audio bank (id | kind | title | category | length | hit | gain | loudness | format | license | where):\n${hits.map(hitLine).join("\n")}`
        : `Nothing in the audio bank matches (${total} sounds in it). Try fewer words, another category, or the next source.\n${WATERFALL}`;
      const notes = [
        head,
        REAL_AUDIO_ONLY,
        kind !== "sfx"
          ? "Music: note each track's id in the version's timeline, and pass the ids used before in exclude_ids next time."
          : null,
        mixLines(),
      ].filter(Boolean);
      return {
        content: notes.join("\n\n"),
        data: { audioBank: { configured: true, source: sourceKind, ids: hits.map((h) => h.id) } },
      };
    },
  };
  return {
    name: "video-audio-bank",
    async tools(ctx) {
      if (!ctx.runId) return [];
      if (opts.offerToAll) return [tool];
      return (await mixesSound(ctx).catch(() => false)) ? [tool] : [];
    },
  };
}
