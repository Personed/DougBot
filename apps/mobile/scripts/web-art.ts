/**
 * The web app's bitmap of the brand written FROM THE CODE of the avatar (`packages/ui/src/brand/talos-avatar.js`,
 * the identity's own drawer):
 *
 *   cd apps/mobile && bun scripts/web-art.ts
 *
 * writes into `apps/web/public/` the glyph a browser notification shows in Android's status bar
 * (`push-badge.png`, one colour on transparent, the system tints it): the Doug's head with the eyes cut out of it,
 * the phone app's own (`brand-assets.ts`). It lives here because the app already has resvg. The share card a link
 * shows (`og.jpg`) is no longer drawn here: it is a 3D render of the team in glass, made in Blender and kept as a file.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import TALOS from "../../../packages/ui/src/brand/talos-avatar.js";

const out = join(import.meta.dir, "..", "..", "web", "public");
const png = (svg: string, width: number) =>
  new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: { loadSystemFonts: false },
  })
    .render()
    .asPng();

writeFileSync(
  join(out, "push-badge.png"),
  png(
    TALOS.avatar({ bot: "doug", tamanho: 96, peca: false, material: "chapado", cor: "#fff", brilho: false, id: "p" }),
    96,
  ),
);
console.log(`push-badge.png written into ${out}`);
