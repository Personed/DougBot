import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const REPO = join(import.meta.dir, "../../..");
const read = (file: string) => readFileSync(join(REPO, file), "utf8");
/** A file as running prose: a comment's "#" and its line breaks left out. */
const flat = (text: string) => text.replace(/^[ \t]*# ?/gm, "").replace(/\s+/g, " ");

test("the guide, the compose file and the ADR say this machine only is the default, and Tailscale isn't", () => {
  const guide = flat(read("SELF_HOSTING.md"));
  expect(guide).toContain("neither (this machine only, the setup's default)");
  expect(guide).toContain("Enter alone takes **This machine only**");
  const compose = flat(read("docker-compose.yml"));
  expect(compose).toContain("neither http://localhost:3000 on this machine only (the setup's default)");
  for (const file of ["SELF_HOSTING.md", "docker-compose.yml", "packages/setup/README.md"]) {
    expect([
      file,
      /Tailscale[`)]* ?\(the setup's default\)|for the default: private HTTPS|by default on your\s+Tailscale|open port \(the setup's default|recommended\), a public/i.test(
        flat(read(file)),
      ),
    ]).toEqual([file, false]);
  }
  expect(read("packages/setup/package.json")).not.toContain("Tailscale network by default");
  expect(read("docs/adr/doug-0044-talos-official-repo.md")).toContain(
    "## Addendum 2026-12-05: Tailscale is no longer the default",
  );
  expect(read("docs/self-host-convidados.md")).toContain("o padrão é **Só nesta máquina**");
});

test("the help pages, in every language, mark this machine only as the default and not Tailscale", () => {
  const MARK: Record<string, [string, string]> = {
    en: ["**Tailscale**, the default", "**This machine only**, the default"],
    "pt-BR": ["**Tailscale**, o padrão", "**Só esta máquina**, o padrão"],
    de: ["**Tailscale**, der Standard", "**Nur dieser Rechner**, der Standard"],
    es: ["**Tailscale**, la opción por defecto", "**Solo esta máquina**, la opción por defecto"],
    fr: ["**Tailscale**, le choix par défaut", "**Cette machine seulement**, le choix par défaut"],
    id: ["**Tailscale**, bawaan", "**Hanya mesin ini**, bawaan"],
    it: ["**Tailscale**, la scelta predefinita", "**Solo questa macchina**, la scelta predefinita"],
    ja: ["**Tailscale** (標準)", "**このマシンだけ** (標準)"],
    ko: ["**Tailscale**(기본값)", "**이 기기만**(기본값)"],
    nl: ["**Tailscale**, de standaard", "**Alleen deze machine**, de standaard"],
    pl: ["**Tailscale**, domyślnie", "**Tylko ta maszyna**, domyślnie"],
    ru: ["**Tailscale**, по умолчанию", "**Только эта машина**, по умолчанию"],
    tr: ["**Tailscale**, varsayılan", "**Yalnızca bu makine**, varsayılan"],
    "zh-Hans": ["**Tailscale**，默认方式", "**只在这台机器**，默认方式"],
  };
  for (const [lang, [not, said]] of Object.entries(MARK)) {
    const page = read(`packages/i18n/src/help/pages.${lang}.ts`);
    expect([lang, page.includes(not), page.includes(said)]).toEqual([lang, false, true]);
  }
});

/* The package isn't published to npm: a guide that runs it with npx hands a person a command that fails. */
test("no guide runs the setup with npx: the way in is the installer", () => {
  const guides = [
    "README.md",
    "SELF_HOSTING.md",
    "CONTRIBUTING.md",
    "docs/self-host-convidados.md",
    "packages/setup/README.md",
    "install.sh",
    ...[...new Glob("packages/i18n/src/help/pages.*.ts").scanSync(REPO)].sort(),
  ];
  for (const file of guides) {
    // npx may run other people's tools (the MCP inspector, mcp-remote), never this setup.
    const npx = read(file)
      .split("\n")
      .filter(
        (line) => /\bnpx\b/.test(line) && !line.includes("@modelcontextprotocol/") && !line.includes("mcp-remote"),
      );
    expect([file, npx]).toEqual([file, []]);
  }
  expect(flat(read("packages/setup/README.md"))).toContain("This package isn't published to npm.");
  // Where "npx …" was once swapped for the installer's command, the words around it still asked for Node.js.
  expect(flat(read("SELF_HOSTING.md"))).not.toMatch(/Node\.js 18 or newer,? [`(]*curl|\| sh` in an empty directory/);
});
