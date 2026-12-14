import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { namesIn } from "../../../scripts/leak-names";
import { carriesHouseText } from "../../../scripts/source-offer";
import {
  buildSonyCraft,
  Cleaner,
  craftLeaks,
  leaksOf,
  mergeCraft,
  PLACEHOLDER,
  reflow,
  rulesOf,
  SONY_SKILLS,
  withoutNamesInParentheses,
} from "../scripts/build-sony-craft";
import { DOUG_TEAM_DIR, GENERATED, renderDougTeamFiles } from "../scripts/doug-team-build";
import { dougAgent, dougSkills } from "../src/doug-team";
import { zip } from "../src/zip";

/*
 * The SONY's roster and the compiler of its craft (docs/adr/doug-0030-time-doug.md, doug-0063): the roster holds the
 * 22 house skills with frontmatter only, and `build-sony-craft.ts` turns an archive into texts that hold no name,
 * contact, address or private path. The real archive is never here: the compiler is tested on a made-up one.
 */

const NEW_SKILLS = [
  "tecnicas-de-movimento-e-camera",
  "render-nuvem-modal",
  "timeline-e-filmcraft",
  "melhoria-continua-edicao",
];

describe("the SONY's roster", () => {
  test("is the video lead with all 22 house skills, the four new ones right after the first two", () => {
    const sony = dougAgent("sony");
    expect(sony).toMatchObject({
      name: "SONY",
      handle: "sony",
      role: "Editor-chefe de Vídeo",
      bot: "sony",
      needsComputer: true,
    });
    expect(sony?.line).toContain("corte pela forma de onda");
    expect(sony?.skills).toEqual([...SONY_SKILLS]);
    expect(sony?.skills.slice(0, 6)).toEqual(["direcao-de-video", "corte-pela-forma-de-onda", ...NEW_SKILLS]);
    expect(new Set(sony?.skills).size).toBe(22);
    const house = dougSkills();
    expect(sony?.skills.filter((s) => !house.has(s))).toEqual([]);
    expect(sony?.thirdPartySkills.length).toBeGreaterThan(20);
    expect(sony?.routines.every((r) => r.paused)).toBe(true);
  });

  test("each new skill names itself, in kebab case, with a description the app can show", () => {
    for (const slug of [...NEW_SKILLS, "recorte-de-pessoa"]) {
      const skill = dougSkills().get(slug);
      expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(slug.length).toBeLessThanOrEqual(64);
      expect(skill?.description.length).toBeGreaterThan(200);
      expect(skill?.description.length).toBeLessThanOrEqual(1024);
    }
  });

  test("every roster file is frontmatter only (the texts are the house's, kept apart)", () => {
    const files = [
      ...readdirSync(join(DOUG_TEAM_DIR, "agents")).map((f) => `agents/${f}`),
      ...readdirSync(join(DOUG_TEAM_DIR, "skills")).map((d) => `skills/${d}/SKILL.md`),
    ];
    const carrying = files.filter((f) =>
      carriesHouseText(`packages/engine/src/doug-team/${f}`, readFileSync(join(DOUG_TEAM_DIR, f))),
    );
    expect(carrying).toEqual([]);
  });

  test("the files it changed hold no name, address, e-mail or phone", () => {
    for (const f of [
      "agents/sony.md",
      ...[...NEW_SKILLS, "recorte-de-pessoa", "direcao-de-video", "corte-pela-forma-de-onda"].map(
        (s) => `skills/${s}/SKILL.md`,
      ),
    ]) {
      const text = readFileSync(join(DOUG_TEAM_DIR, f), "utf8");
      expect({ f, leaks: [...namesIn(f, text), ...leaksOf(text)] }).toEqual({ f, leaks: [] });
    }
  });

  test("the generated file is the roster as it is now (bun run doug-team:build)", async () => {
    expect(await Bun.file(GENERATED).text()).toBe(renderDougTeamFiles(DOUG_TEAM_DIR));
  });
});

/** A made-up archive laid out as the house's: its standing text, its manual with rules, a recipe and the library. */
function fakeArchive(dir: string) {
  const root = "editor-video-talos";
  const manual = zip([
    [
      "editor-video-zim/SKILL.md",
      "---\nname: editor-video-zim\ndescription: Manual de teste.\n---\n# Manual\n\nCarregue sempre e leia tudo. Fale com fulano@exemplo.com.br ou (11) 98765-4321.\n",
    ],
    [
      "editor-video-zim/references/regras/corte-e-ritmo.md",
      [
        "# Regras: corte e ritmo",
        "",
        "**R01. Corte sempre pela forma de onda.**",
        "Cada borda cai em silêncio real de pelo menos 80 ms. Padrão Quixabeira: olhe 1 s em volta.",
        "Por quê: em 26/10 a Quixabeira perdeu uma palavra, segundo",
        "o relatório da revisão.",
        "Fonte: `/home/alguem/kit/onda.py`.",
        "",
        "**R02. Vale curto dentro da palavra não é silêncio.**",
        "A oclusão de 20 a 40 ms não conta (≥ 1,40x no padrão Quixabeira).",
      ].join("\n"),
    ],
    ["editor-video-zim/references/clientes/quixabeira.md", "# Quixabeira\n\nTudo do cliente.\n"],
  ]);
  const outer = zip([
    [
      `${root}/1-agente/instrucoes-permanentes.md`,
      "# Instruções\n\nCole isto.\n\n---\n\nVocê é o editor. Leia a ficha (`references/clientes/`). Veja https://exemplo.com/x e o ok do Quixabeira por escrito; nada sobe antes.\n",
    ],
    [`${root}/2-skills-talos/0-mestre/editor-video-zim.zip`, manual],
    [`${root}/3-acervo/ferramentas-nuvem/LEIA-ME.md`, "# Nuvem\n\nToken em `~/.modal.toml`. Use L40S.\n"],
  ]);
  const path = join(dir, "archive.zip");
  writeFileSync(path, outer);
  return path;
}

describe("the craft compiler", () => {
  test("builds the agent and all 21 skills, with no name, contact, address or private path left", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sony-craft-"));
    try {
      const { craft, report } = await buildSonyCraft({ zip: fakeArchive(dir), deny: ["Quixabeira"] });
      expect(Object.keys(craft.agents)).toEqual(["sony"]);
      expect(Object.keys(craft.skills).sort()).toEqual([...SONY_SKILLS].sort());
      const all = JSON.stringify(craft);
      for (const gone of [
        "Quixabeira",
        "quixabeira",
        "fulano@",
        "98765",
        "exemplo.com",
        "/home/alguem",
        "~/.modal",
        "26/10",
      ])
        expect({ gone, found: all.includes(gone) }).toEqual({ gone, found: false });
      expect(craftLeaks(craft)).toEqual([]);
      // The client's file never goes in; the rule does, its number kept, its incident and source gone.
      expect(Object.keys(craft.skillFiles["direcao-de-video"] ?? {}).some((p) => p.includes("clientes"))).toBe(false);
      const rules = craft.skillFiles["corte-pela-forma-de-onda"]?.["references/regras/corte-e-ritmo.md"] ?? "";
      expect(rules).toContain("pelo menos 80 ms");
      expect(rules).toContain("(≥ 1,40x)");
      expect(rules).not.toContain("Por quê");
      const agent = craft.agents.sony ?? "";
      expect(agent).toContain("# SONY, Editor-chefe de Vídeo");
      expect(agent).toContain("a memória do workspace sobre o cliente");
      expect(agent).toContain("o ok da pessoa responsável por escrito");
      expect(agent).toContain("present_video_templates");
      expect(agent).toContain("US$ 30");
      expect(agent).toContain("set_review_timeline");
      expect(agent).toContain("**R01.** Corte sempre pela forma de onda.");
      expect(agent).not.toContain(PLACEHOLDER);
      expect(report.archiveSkills).toEqual({ used: 1, client: 0, thirdParty: 0, unknown: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a base bundle keeps its texts; the SONY's skills keep theirs and gain the file index", () => {
    const craft = {
      agents: { sony: "# SONY novo" },
      skills: {
        "direcao-de-video": "# novo\n\n## Arquivos desta skill\n\n- `references/a.md`\n",
        "render-nuvem-modal": "# nuvem\n",
      },
      skillFiles: { "direcao-de-video": { "references/a.md": "a" } },
    };
    const merged = mergeCraft(craft, {
      agents: { rosa: "# ROSA", sony: "# SONY velho" },
      skills: { "direcao-de-video": "# texto da casa" },
    });
    expect(merged.agents).toEqual({ rosa: "# ROSA", sony: "# SONY novo" });
    expect(merged.skills["direcao-de-video"]).toBe(
      "# texto da casa\n\n## Arquivos desta skill\n\n- `references/a.md`\n",
    );
    expect(merged.skills["render-nuvem-modal"]).toBe("# nuvem\n");
    expect(merged.skillFiles?.["direcao-de-video"]).toEqual({ "references/a.md": "a" });
  });

  test("the cleaner's pieces: names by list, tokens, parentheses, rules and wrapped lines", () => {
    const cleaner = new Cleaner([], new Set(["corte", "onda"]), new Set(["quixabeira"]));
    expect(cleaner.clean("Corte da Quixabeira em https://exemplo.com e /home/x/y.", true)).toBe(
      "Corte da [nome] em (link) e <pasta>",
    );
    expect(cleaner.clean("Por quê: um caso\ncom data.\n\n- regra fica", true)).toBe("\n- regra fica");
    expect(withoutNamesInParentheses("escala (≥ 1,40x no padrão [nome]) e (do [nome])")).toBe("escala (≥ 1,40x) e");
    expect(rulesOf("**R07. Título.**\nCorpo da regra.\n\n**R08. Outra.**\n")).toEqual([
      { id: "R07", title: "Título.", body: "Corpo da regra." },
      { id: "R08", title: "Outra.", body: "" },
    ]);
    expect(reflow("1. uma linha\n   que segue\n\n| a |\n| b |")).toBe("1. uma linha que segue\n\n| a |\n| b |");
    expect(leaksOf("veja https://github.com/a/b")).toEqual([]);
    expect(leaksOf("veja https://exemplo.com")).toEqual(["link"]);
  });
});
