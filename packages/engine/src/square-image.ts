import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * A logo as a square of at most `SQUARE_LOGO` points, WebP (a portal client's, the Portal list's tile): a square
 * picture only gets smaller; any other is centre-cropped to a square first. Bun's image API resizes but doesn't crop,
 * so the crop is drawn by resvg (already in the engine for SVGs): the picture fills a square SVG with
 * `preserveAspectRatio="xMidYMid slice"`. Null when the bytes can't be read (the caller keeps them as they came).
 */
export const SQUARE_LOGO = 512;

type ResvgModule = typeof import("@resvg/resvg-wasm");
let resvg: Promise<ResvgModule | null> | null = null;

/** resvg's WebAssembly, loaded once; another part of the engine may have loaded it already (`enableSvgRasterizer`). */
function loadResvg(): Promise<ResvgModule | null> {
  resvg ??= (async () => {
    try {
      const mod = await import("@resvg/resvg-wasm");
      const require = createRequire(import.meta.url);
      await mod.initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm"))).catch((error: unknown) => {
        // Loaded before by `enableSvgRasterizer`: the module is ready all the same.
        if (!String(error).includes("Already initialized")) throw error;
      });
      return mod;
    } catch {
      return null;
    }
  })();
  return resvg;
}

/** The square side a picture is cut to: its short side, never past `SQUARE_LOGO`. */
export const squareSide = (width: number, height: number) => Math.max(1, Math.min(SQUARE_LOGO, width, height));

export async function squareLogo(bytes: Uint8Array): Promise<{ body: Uint8Array; type: "image/webp" } | null> {
  try {
    const image = new Bun.Image(bytes, { maxPixels: 50_000_000 });
    const { width, height } = await image.metadata();
    if (!width || !height) return null;
    const side = squareSide(width, height);
    if (width === height) {
      const body = await image
        .resize(side, side, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 88 })
        .bytes();
      return { body, type: "image/webp" };
    }
    const mod = await loadResvg();
    if (!mod) return null;
    // The picture at the size the square needs (its short side the square's), as a PNG resvg reads.
    const scale = side / Math.min(width, height);
    const png = await new Bun.Image(bytes, { maxPixels: 50_000_000 })
      .resize(Math.round(width * scale), Math.round(height * scale), { fit: "fill" })
      .png()
      .bytes();
    const href = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}"><image href="${href}" x="0" y="0" width="${side}" height="${side}" preserveAspectRatio="xMidYMid slice"/></svg>`;
    const drawing = new mod.Resvg(svg, { fitTo: { mode: "original" } });
    let square: Uint8Array;
    try {
      square = drawing.render().asPng();
    } finally {
      drawing.free();
    }
    const body = await new Bun.Image(square).webp({ quality: 88 }).bytes();
    return { body, type: "image/webp" };
  } catch {
    return null;
  }
}
