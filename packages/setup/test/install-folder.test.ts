import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * install.sh's `talos_folder`, run as the installer runs it: a folder made before the TALOS name keeps being used,
 * one the original project (agentes.chat) made never is, since TALOS can't open its database.
 */
const INSTALLER = readFileSync(join(import.meta.dir, "../../../install.sh"), "utf8");
const FUNCTION = /^talos_folder\(\) \{\n[\s\S]*?^\}\n/m.exec(INSTALLER)?.[0] ?? "";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "install-folder-"));
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

const isTALOSs = (dir: string) => Bun.spawnSync(["sh", "-c", `${FUNCTION}talos_folder "$1"`, "sh", dir]).exitCode === 0;

test("install.sh has the function", () => {
  expect(FUNCTION).toContain("agentes-chat/agentes");
});

test("a folder the original project made is never taken for TALOS's", () => {
  const upstream = `services:\n  agentes:\n    image: "\${AGENTES_IMAGE:-ghcr.io/agentes-chat/agentes:latest}"\n`;
  expect(isTALOSs(folder({ ".env": "AGENTES_SECRET=x\n", "docker-compose.yml": upstream }))).toBe(false);
  expect(isTALOSs(folder({ ".env": "", "compose.yaml": "image: ghcr.io/agentes-chat/agentes@sha256:abc\n" }))).toBe(
    false,
  );
});

test("a TALOS install from before the rename keeps its folder", () => {
  const talos = `services:\n  talos:\n    image: "\${TALOS_IMAGE:-ghcr.io/talosapp/talos:latest}"\n    backup: ghcr.io/agentes-chat/backup:latest\n`;
  expect(isTALOSs(folder({ ".env": "TALOS_SECRET=x\n", "docker-compose.yml": talos }))).toBe(true);
});

test("a folder without .env or a compose file is no install", () => {
  expect(isTALOSs(folder({ "docker-compose.yml": "services:\n" }))).toBe(false);
  expect(isTALOSs(folder({ ".env": "X=1\n" }))).toBe(false);
  expect(isTALOSs(join(tmpdir(), "no-such-folder-install-test"))).toBe(false);
});
