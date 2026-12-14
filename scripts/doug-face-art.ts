// Writes packages/ui/src/motion/doug-face-art.gen.ts: the still parts of the Doug the web's moving face draws its eyes
// over (docs/adr/doug-0060-animations.md), drawn by the identity's own drawers so the web keeps no hand-made copy: the
// official logo's ground and its peeking head without eyes (the app icons' drawer, apps/mobile/src/brand/doug-icons.js,
// `iconParts`), and his head alone without eyes, black by day and green glass by night (talos-avatar.js). Run
// `bun scripts/doug-face-art.ts` after a drawer changes (a test keeps the file in step).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dougFaceArt } from "../packages/ui/scripts/doug-face-art-source";

const out = join(import.meta.dir, "../packages/ui/src/motion/doug-face-art.gen.ts");
writeFileSync(out, dougFaceArt());
// In the repo's format, as everything else checked in.
Bun.spawnSync([join(import.meta.dir, "../node_modules/.bin/biome"), "format", "--write", out]);
console.log(`wrote ${out}`);
