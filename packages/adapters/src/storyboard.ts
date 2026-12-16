import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "./ffmpeg";

export const storyboardLimits = {
  scenes: 12,
  seconds: 60,
  bytes: 8 * 1024 * 1024,
  width: 360,
  height: 640,
  fps: 12,
  /** Scene cuts fall on whole seconds, so one GIF frame a second keeps every cut and the per-frame palettes under `bytes`. */
  gifFps: 1,
  wallMs: 35_000,
  cpuSeconds: 30,
  memoryBytes: 512 * 1024 * 1024,
} as const;

export type StoryboardFormat = "mp4" | "gif";

export interface StoryboardComposition {
  template: { id: "portrait-captions"; version: 1 };
  seconds: number;
  scenes: {
    position: number;
    seconds: number;
    title: string;
    caption: string;
    transition: "cut";
    asset: null;
  }[];
}

export interface StoryboardRenderer {
  render(composition: StoryboardComposition, format: StoryboardFormat, signal: AbortSignal): Promise<Uint8Array>;
}

export function storyboardCaptionLines(text: string) {
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .flatMap((line) => {
      const letters = [...line];
      return letters.length === 0
        ? [""]
        : Array.from({ length: Math.ceil(letters.length / 25) }, (_, i) => letters.slice(i * 25, i * 25 + 25).join(""));
    });
}

const prefix = "talos-storyboard-";

async function sweep(root: string) {
  const entries = await readdir(root, { withFileTypes: true });
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
      .map(async (entry) => {
        const dir = join(root, entry.name);
        const info = await stat(dir).catch(() => null);
        if (info && Date.now() - info.mtimeMs > 10 * 60_000) await rm(dir, { recursive: true, force: true });
      }),
  );
}

export function ffmpegStoryboardRenderer(): StoryboardRenderer | null {
  const binary = findFfmpeg();
  const prlimit = process.platform === "linux" ? Bun.which("prlimit") : null;
  if (!binary || !prlimit) return null;
  return {
    async render(composition, format, signal) {
      signal.throwIfAborted();
      const seconds = composition.scenes.reduce((sum, scene) => sum + scene.seconds, 0);
      if (
        !composition.scenes.length ||
        composition.scenes.length > storyboardLimits.scenes ||
        seconds > storyboardLimits.seconds
      )
        throw new Error("storyboard composition past its limits");
      const root = tmpdir();
      await sweep(root);
      const dir = await mkdtemp(join(root, prefix));
      try {
        const { width, height, bytes, cpuSeconds, memoryBytes, wallMs } = storyboardLimits;
        const gif = format === "gif";
        const fps = gif ? storyboardLimits.gifFps : storyboardLimits.fps;
        const layers: string[] = [];
        let start = 0;
        for (const [i, scene] of composition.scenes.entries()) {
          const end = start + scene.seconds;
          const enabled = `enable='gte(t,${start})*lt(t,${end})'`;
          const title = `title-${i}.txt`;
          const caption = `caption-${i}.txt`;
          await Promise.all([
            writeFile(join(dir, title), storyboardCaptionLines(scene.title).join("\n")),
            writeFile(join(dir, caption), storyboardCaptionLines(scene.caption).join("\n")),
          ]);
          layers.push(
            `drawtext=font=monospace:textfile=${title}:expansion=none:x=20:y=36:fontsize=20:line_spacing=4:fontcolor=0xe9b678:${enabled}`,
            `drawtext=font=monospace:textfile=${caption}:expansion=none:x=20:y=104:fontsize=17:line_spacing=3:fontcolor=white:${enabled}`,
          );
          start = end;
        }
        const chain = `[0:v]${layers.join(",")}`;
        const graph = gif
          ? `${chain},split[a][b];[a]palettegen=max_colors=64:stats_mode=single[p];[b][p]paletteuse=new=1[v]`
          : `${chain},format=yuv420p[v]`;
        const output = join(dir, gif ? "preview.gif" : "preview.mp4");
        const child = Bun.spawn(
          [
            prlimit,
            `--as=${memoryBytes}:${memoryBytes}`,
            `--cpu=${cpuSeconds}:${cpuSeconds + 1}`,
            `--fsize=${bytes}:${bytes}`,
            "--",
            binary,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-filter_complex_threads",
            "1",
            "-filter_threads",
            "1",
            "-protocol_whitelist",
            "file",
            "-f",
            "lavfi",
            "-i",
            `color=c=0x171419:s=${width}x${height}:r=${fps}:d=${composition.seconds}`,
            "-filter_complex",
            graph,
            "-map",
            "[v]",
            "-an",
            "-threads",
            "1",
            "-frames:v",
            String(composition.seconds * fps),
            ...(gif
              ? ["-loop", "-1", "-final_delay", String(100 / fps)]
              : ["-c:v", "libx264", "-preset", "veryfast", "-movflags", "+faststart"]),
            output,
          ],
          {
            cwd: dir,
            env: { PATH: "/usr/bin:/bin", HOME: dir, LANG: "C.UTF-8" },
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          },
        );
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(wallMs)]);
        const kill = () => child.kill("SIGKILL");
        deadline.addEventListener("abort", kill, { once: true });
        if (deadline.aborted) kill();
        try {
          if ((await child.exited) !== 0 || deadline.aborted) throw new Error("storyboard render failed");
          const info = await stat(output);
          if (info.size <= 0 || info.size >= bytes) throw new Error("storyboard output size");
          return await readFile(output);
        } finally {
          deadline.removeEventListener("abort", kill);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
