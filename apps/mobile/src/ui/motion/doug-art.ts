import { artFrame, type DougArt, SOLTA } from "@talos/ui/motion/doug-face";
import { iconParts } from "@/brand/doug-icons.js";
import TALOS from "@/brand/talos-avatar.js";

/**
 * The still parts of the Doug the animated face draws its eyes over (docs/adr/doug-0060-animations.md), drawn by the
 * identity's code once per process: the official logo's ground and its head without eyes, and his head alone without
 * eyes (black and glossy on a light stage, green glass on a dark one, as the icons by day and by night).
 */
const cache = new Map<string, string>();
const once = (key: string, make: () => string) => {
  let v = cache.get(key);
  if (v === undefined) {
    v = make();
    cache.set(key, v);
  }
  return v;
};

export const LOGO_ICON = { ground: "day", color: "green", face: "normal", pose: "peek" } as const;

export function logoGround(): string {
  return once("logo-ground", () => iconParts(LOGO_ICON).ground);
}

export function logoFigure(): string {
  return once("logo-figure", () => iconParts(LOGO_ICON).figure);
}

export function headArt(dark: boolean): string {
  return once(`head-${dark ? "d" : "l"}`, () =>
    TALOS.avatar({
      bot: "doug",
      peca: false,
      brilho: false,
      olhar: "sem-olhos",
      id: dark ? "dfd" : "dfl",
      ...(dark ? {} : { material: "preto" as const }),
    }),
  );
}

export type DougSurface = "auto" | "light" | "dark";

/** Resolves whether `DougFace` draws its dark-stage green glass head (`true`) or light-surface glossy black head (`false`). */
export function resolveDougDark(scheme: "light" | "dark", surface: DougSurface = "auto"): boolean {
  if (surface === "light") return false;
  if (surface === "dark") return true;
  return scheme === "dark";
}

/** The eyes' color: white on the black head (the logo, the light stage), the drawer's ink on the green glass head. */
export function eyeInk(art: DougArt, dark: boolean): string {
  return art === "head" && dark ? "#0A0A0A" : "#FFFFFF";
}

/** The steps from a `size` canvas to the drawer's inner coordinates, as a 3 × 3 matrix's operations in SVG order. */
export function eyeSteps(art: DougArt, size: number) {
  const f = artFrame(art);
  return {
    scale: size / f.box,
    tx: f.tx,
    ty: f.ty,
    radians: (f.degrees * Math.PI) / 180,
    k: f.k,
    solta: SOLTA,
  };
}
