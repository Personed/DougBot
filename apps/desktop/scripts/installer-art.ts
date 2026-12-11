/**
 * Draws the Windows installer's pictures (build/installer/installer.nsh, electron-builder.yml `nsis`). Run by CI
 * before packaging on Windows (`bun apps/desktop/scripts/installer-art.ts`).
 *
 * TALOS: the pictures are the brand's own, drawn from the identity's code (the Doug, as in icons.ts) and the
 * name in curves, on the brand's dark stage; the sky, the pixel agent and the wordmark of pixel-art.ts are not used.
 *
 * Outputs (ignored by git), 24-bit BMPs at twice the size Windows shows them at 100% (the installer scales them
 * to its controls, so they stay sharp at 150% and 200%):
 *   build/installer/side.bmp       328×628  the welcome page's side (164×314)
 *   build/installer/side-done.bmp  328×628  the finish page's side: the same, the Doug done with the work
 *   build/installer/header.bmp     300×114  the header of the pages between (150×57)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { doug, name, PAPER, picture, STAGE } from "./brand-art";
import type { Picture } from "./pixel-art";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/* ---------- The three pictures ---------- */

/** The welcome and finish pages' side (164×314): the Doug on the stage, his light on the floor, the name under him. */
function side(done: boolean): Picture {
  const W = 164;
  const H = 314;
  return picture(
    W,
    H,
    STAGE,
    doug((W - 104) / 2, 78, 104, { brilho: true, estado: done ? "terminou" : "ok" }) + name(W / 2, 206, 92, "#FFFFFF"),
  );
}

/** The header (150×57), right of the page's title: the Doug close up on the installer's white. */
function header(): Picture {
  const W = 150;
  const H = 57;
  return picture(W, H, PAPER, doug(W - 52, 9, 40, { perto: true }));
}

const dir = join(root, "build", "installer");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "side.bmp"), side(false).bmp());
writeFileSync(join(dir, "side-done.bmp"), side(true).bmp());
writeFileSync(join(dir, "header.bmp"), header().bmp());
console.log("installer art: side.bmp, side-done.bmp and header.bmp written");
