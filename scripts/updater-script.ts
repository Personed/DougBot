/**
 * Copies deploy/updater/update.sh into docker-compose.yml's `updater-script` config, which the `updater` service runs
 * (docs/adr/doug-0077-self-host-updates.md): self-hosters download the compose file alone. Every $ becomes $$, which
 * Compose turns back into $. Run after every change to the script (`bun run sync:updater`); deploy/updater.test.ts
 * fails while the two differ.
 */
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const script = readFileSync(new URL("deploy/updater/update.sh", root), "utf8");

const file = new URL("docker-compose.yml", root);
const compose = readFileSync(file, "utf8");
// The block scalar: its lines indented under `content: |`, and the blank lines inside it.
const block = /(\n {2}updater-script:\n {4}content: \|\n)((?: {6}.*\n|\n(?= {6}))*)/;
if (!block.test(compose)) throw new Error("docker-compose.yml has no updater-script config");
const indented = script
  .replace(/\n$/, "")
  .replaceAll("$", "$$$$")
  .split("\n")
  .map((line) => (line ? `      ${line}\n` : "\n"))
  .join("");
writeFileSync(
  file,
  compose.replace(block, (_, head: string) => head + indented),
);
