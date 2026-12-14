import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Where the official TALOS icon PNG may be: `MEETING_LOGO_PNG`, beside this file, or the web app's in a checkout. */
export function talosLogoPngCandidates(): string[] {
  return [
    process.env.MEETING_LOGO_PNG ?? "",
    join(import.meta.dir, "assets", "talos-logo.png"),
    join(import.meta.dir, "..", "..", "apps", "web", "public", "icon-512.png"),
  ].filter(Boolean);
}

/** The first official logo PNG that exists, or null. */
export function findTALOSLogoPng(candidates: readonly string[] = talosLogoPngCandidates()): string | null {
  return candidates.find((p) => existsSync(p)) ?? null;
}

/**
 * Generates a static 1 FPS Y4M (640x360) virtual camera asset displaying the official
 * TALOS mark on a dark stage for `--use-file-for-fake-video-capture` (docs/adr/doug-0126-meeting-bot.md).
 *
 * The official app icon PNG (`assets/talos-logo.png`, the same file as `apps/web/public/icon-512.png`) is
 * composited by `ffmpeg` onto a `#0a0a0a` 640x360 frame with rounded corners (docs/adr/doug-0127-meetings-hub.md).
 * When the PNG is missing, or `ffmpeg` can't read it, a procedural PPM badge (`#d97706` squircle, `#0a0a0a` Doug
 * silhouette with white eyes) is drawn instead, so minimal containers still get a camera (~10-20 MB/h at 1 FPS).
 */

const WIDTH = 640;
const HEIGHT = 360;

function inRoundedRect(x: number, y: number, cx: number, cy: number, halfW: number, halfH: number, r: number) {
  const dx = Math.max(Math.abs(x - cx) - (halfW - r), 0);
  const dy = Math.max(Math.abs(y - cy) - (halfH - r), 0);
  return dx * dx + dy * dy <= r * r;
}

/** Draws a crisp 640x360 PPM buffer with the TALOS badge centered on the dark canvas. */
export function renderTALOSCameraPpm(): Uint8Array {
  const header = Buffer.from(`P6\n${WIDTH} ${HEIGHT}\n255\n`, "ascii");
  const pixels = new Uint8Array(WIDTH * HEIGHT * 3);

  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      // Subtle radial glow behind the Doug badge (`#0a0a0a` stage)
      const dist = Math.hypot((x - cx) / 220, (y - cy) / 140);
      const glow = Math.max(0, 1 - dist) * 0.12;
      let r = Math.round(10 + 156 * glow);
      let g = Math.round(10 + 250 * glow);
      let b = Math.round(10 + 5 * glow);

      // Outer TALOS green squircle (`#d97706`, 144x144 centered)
      if (inRoundedRect(x, y, cx, cy, 72, 72, 34)) {
        r = 156;
        g = 250;
        b = 5;

        // Inner dark Doug head silhouette (`#0a0a0a`)
        if (inRoundedRect(x, y, cx, cy + 6, 48, 44, 24)) {
          r = 10;
          g = 10;
          b = 10;
        }
        // Iconic crest notch on top of the Doug silhouette
        if (inRoundedRect(x, y, cx + 10, cy - 30, 24, 16, 10)) {
          r = 10;
          g = 10;
          b = 10;
        }
        // Two white pill eyes (`#ffffff`)
        if (inRoundedRect(x, y, cx - 18, cy + 12, 8, 15, 7) || inRoundedRect(x, y, cx + 18, cy + 12, 8, 15, 7)) {
          r = 255;
          g = 255;
          b = 255;
        }
      }

      // Subtle recording status dot (`#d97706`) at bottom center
      if (Math.hypot(x - (cx - 48), y - (cy + 104)) <= 5) {
        r = 156;
        g = 250;
        b = 5;
      }
      // Subtle horizontal pill bar indicating "TALOS Notes"
      if (inRoundedRect(x, y, cx + 12, cy + 104, 46, 3, 2)) {
        r = 210;
        g = 218;
        b = 210;
      }

      const idx = (y * WIDTH + x) * 3;
      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
    }
  }

  const out = new Uint8Array(header.length + pixels.length);
  out.set(header, 0);
  out.set(pixels, header.length);
  return out;
}

async function ffmpeg(args: string[]): Promise<boolean> {
  try {
    const proc = Bun.spawn(["ffmpeg", "-y", "-loglevel", "error", ...args], { stdout: "ignore", stderr: "pipe" });
    return (await proc.exited) === 0;
  } catch {
    return false;
  }
}

/** The logo is scaled to this square, its corners rounded by this radius, centered slightly above the middle. */
const LOGO_SIZE = 176;
const LOGO_RADIUS = 40;

/** `ffmpeg` arguments compositing the logo PNG onto the dark 640x360 stage as one 1 FPS Y4M frame. */
export function logoCompositeArgs(logoPng: string, targetPath: string): string[] {
  const corner = `if(gt(hypot(max(abs(X-W/2)-(W/2-${LOGO_RADIUS}),0),max(abs(Y-H/2)-(H/2-${LOGO_RADIUS}),0)),${LOGO_RADIUS}),0,255)`;
  return [
    "-f",
    "lavfi",
    "-i",
    `color=c=0x0a0a0a:s=${WIDTH}x${HEIGHT}:r=1`,
    "-i",
    logoPng,
    "-filter_complex",
    `[1:v]scale=${LOGO_SIZE}:${LOGO_SIZE},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${corner}'[logo];[0:v][logo]overlay=(W-w)/2:(H-h)/2-12:format=auto,format=yuv420p`,
    "-frames:v",
    "1",
    "-r",
    "1",
    "-f",
    "yuv4mpegpipe",
    targetPath,
  ];
}

/**
 * Ensures a 1 FPS static `.y4m` virtual camera file exists at `targetPath`: the official logo PNG when there is one,
 * else the procedural badge. Returns null if `ffmpeg` is absent.
 */
export async function ensureTALOSLogoY4m(
  targetPath: string,
  options: { logoPng?: string | null } = {},
): Promise<string | null> {
  if (existsSync(targetPath)) return targetPath;
  mkdirSync(dirname(targetPath), { recursive: true });

  const logoPng = options.logoPng === undefined ? findTALOSLogoPng() : options.logoPng;
  if (
    logoPng &&
    existsSync(logoPng) &&
    (await ffmpeg(logoCompositeArgs(logoPng, targetPath))) &&
    existsSync(targetPath)
  ) {
    return targetPath;
  }

  const ppmPath = join(dirname(targetPath), "talos-logo.ppm");
  writeFileSync(ppmPath, renderTALOSCameraPpm());
  const ok = await ffmpeg(["-i", ppmPath, "-vf", "format=yuv420p", "-r", "1", "-f", "yuv4mpegpipe", targetPath]);
  return ok && existsSync(targetPath) ? targetPath : null;
}
