import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "./ffmpeg";

export type StoryboardFormat = "mp4" | "gif";

export interface StoryboardScene {
  title: string;
  caption: string;
  seconds: number;
}

export const STORYBOARD_LIMITS = { scenes: 12, seconds: 60, bytes: 12 * 1024 * 1024 } as const;

function wrap(text: string, width: number, maxLines: number): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .split(/\s+/)) {
    const letters = Array.from(word);
    for (let i = 0; i < letters.length; i += width) {
      const piece = letters.slice(i, i + width).join("");
      if (line && Array.from(line).length + Array.from(piece).length + 1 > width) {
        lines.push(line);
        line = "";
      }
      if (lines.length >= maxLines) return `${lines.slice(0, -1).join("\n")}\n${lines[maxLines - 1]}…`.trim();
      line = line ? `${line} ${piece}` : piece;
    }
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

/** Renders a fixed portrait template. The scene text is read literally from local files, never as a filter argument. */
export async function renderStoryboardMedia(
  scenes: readonly StoryboardScene[],
  format: StoryboardFormat,
  { binary = findFfmpeg(), signal }: { binary?: string | null; signal?: AbortSignal } = {},
): Promise<Uint8Array | null> {
  if (format !== "mp4" && format !== "gif") return null;
  const seconds = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
  if (
    !binary ||
    signal?.aborted ||
    scenes.length < 1 ||
    scenes.length > STORYBOARD_LIMITS.scenes ||
    scenes.some(
      (s) => !Number.isFinite(s.seconds) || s.seconds < 0.25 || s.title.length > 180 || s.caption.length > 1500,
    ) ||
    seconds > STORYBOARD_LIMITS.seconds + 0.00001
  )
    return null;

  const dir = await mkdtemp(join(tmpdir(), "talos-storyboard-"));
  const output = join(dir, `storyboard.${format}`);
  try {
    await Promise.all(
      scenes.map(async (scene, i) => {
        const title = wrap(scene.title, 18, 3);
        const caption = wrap(scene.caption, 25, 9);
        await Promise.all([
          writeFile(join(dir, `title-${i}.txt`), title),
          writeFile(join(dir, `caption-${i}.txt`), caption),
        ]);
      }),
    );
    let start = 0;
    const draw = scenes.flatMap((scene, i) => {
      const end = start + scene.seconds;
      const enabled = `enable='gte(t,${start.toFixed(5)})*lt(t,${end.toFixed(5)})'`;
      start = end;
      return [
        `drawtext=font=Sans:textfile=title-${i}.txt:expansion=none:x=32:y=150:fontsize=28:line_spacing=6:fontcolor=0xe9b678:${enabled}`,
        `drawtext=font=Sans:textfile=caption-${i}.txt:expansion=none:x=32:y=292:fontsize=18:line_spacing=8:fontcolor=0xf5f2ee:${enabled}`,
        `drawbox=x=32:y=574:w=${Math.round((296 * (i + 1)) / scenes.length)}:h=3:color=0xe9b678:t=fill:${enabled}`,
      ];
    });
    const chain = [`[0:v]drawbox=x=32:y=574:w=296:h=3:color=0x514239:t=fill`, ...draw].join(",");
    const gif = format === "gif";
    const graph = gif
      ? `${chain},split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse[v]`
      : `${chain},format=yuv420p[v]`;
    const deadline = AbortSignal.timeout(35_000);
    const done = Bun.spawn(
      [
        binary,
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-filter_complex_threads",
        "1",
        "-f",
        "lavfi",
        "-i",
        `color=c=0x171419:s=360x640:r=12:d=${seconds.toFixed(5)}`,
        "-filter_complex",
        graph,
        "-map",
        "[v]",
        "-an",
        "-threads",
        "1",
        ...(gif ? ["-loop", "0"] : ["-c:v", "libx264", "-preset", "veryfast", "-movflags", "+faststart"]),
        output,
      ],
      {
        cwd: dir,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      },
    );
    if ((await done.exited) !== 0) return null;
    const { size } = await stat(output);
    return size < 1 || size > STORYBOARD_LIMITS.bytes ? null : await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
