import { PixelSky, type SkyOptions, softTones, spriteTone } from "@talos/ui";

const S = Math.sin;
const C = Math.cos;
type Clear = SkyOptions["clear"];

/**
 * The sign-in screen's horizon: soft tones rising from the page
 * at the bottom, a few agents passing. Calm, so the one question above stays the subject. `clear`: the form, where a
 * short screen brings it down onto the horizon.
 */
export function AuthHorizon({ clear }: { clear?: Clear }) {
  const opts: SkyOptions = {
    pixel: 4,
    surface: "--bg",
    palette: (bg) => softTones("sky", bg),
    body: spriteTone("sky"),
    near: 0,
    ceil: 0.3,
    light: 0.06,
    sprites: 6,
    clear,
    base: (u, v, tt) => {
      const s = Math.max(0, (v - 0.2) / 0.8);
      const e = s * s * (3 - 2 * s);
      return 0.78 * e + 0.05 * S(u * 4 + tt * 0.4) * e;
    },
    blobs: (tt) => [
      [0.2 + 0.1 * C(tt * 0.17), 0.95, 0.06, 0.08],
      [0.8 + 0.1 * S(tt * 0.13), 0.92, 0.06, 0.08],
    ],
  };
  return (
    <span className="auth__horizon" aria-hidden="true">
      <PixelSky options={opts} />
    </span>
  );
}
