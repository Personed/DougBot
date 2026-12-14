// Refresh the browser favicon from the same source as the app and landing.
import { writeFileSync } from "node:fs";
import { TALOS_HELMET_SVG } from "../packages/ui/src/brand/talos-helmet.ts";

writeFileSync(new URL("../apps/web/public/favicon.svg", import.meta.url), `${TALOS_HELMET_SVG()}\n`);
writeFileSync(new URL("../apps/web/public/talos-helmet-shell.svg", import.meta.url), `${TALOS_HELMET_SVG(false)}\n`);
