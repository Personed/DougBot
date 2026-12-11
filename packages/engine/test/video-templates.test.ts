import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import { compileBlock, parseBlockSpec, VIDEO_TEMPLATE_PREVIEW, viewBlock } from "@talos/ui/blocks/spec";
import { getArtifact } from "../src/artifacts";
import type { ToolContext } from "../src/tools/types";
import {
  createVideoTemplateToolSource,
  listVideoTemplates,
  PRESENT_VIDEO_TEMPLATES_TOOL,
  VIDEO_TEMPLATES,
  videoTemplatesSpec,
} from "../src/video-templates";
import { type Fixture, setup } from "./fixtures";

const PUBLIC = join(import.meta.dir, "..", "..", "..", "apps", "web", "public");

const IDS = [
  "edit-falando-premium",
  "corte-live-viral",
  "edicao-3d-cinema",
  "tela-dividida-motion",
  "motion-kinetic-type",
  "editorial-papel",
  "promo-lancamento",
  "depoimento-historia",
];

describe("the editing styles", () => {
  test("are the eight styles, each with both languages, a 5 s preview and its skill", () => {
    expect(VIDEO_TEMPLATES.map((t) => t.id)).toEqual(IDS);
    const skills = VIDEO_TEMPLATES.map((t) => t.skillSlug);
    expect(new Set(skills).size).toBe(8);
    for (const t of VIDEO_TEMPLATES) {
      for (const lang of [t.pt, t.en]) {
        expect(lang.name.length).toBeGreaterThan(0);
        expect(lang.summary.length).toBeGreaterThan(0);
        expect(lang.bestFor.length).toBeGreaterThan(0);
        // What a person reads has no semicolon and no em dash.
        expect(`${lang.name} ${lang.summary} ${lang.bestFor}`).not.toMatch(/[;—]/);
      }
      expect(t.durationPreviewSec).toBe(5);
      expect(["9:16", "16:9"]).toContain(t.aspect);
      expect(t.previewUrl).toBe(`/video-templates/${t.id}.webp`);
      expect(VIDEO_TEMPLATE_PREVIEW.test(t.previewUrl)).toBe(true);
      expect(t.tags).toHaveLength(4);
      expect(t.defaults.fps).toBeGreaterThan(0);
      expect(t.defaults.resolution).toBe(t.aspect === "9:16" ? "1080x1920" : "1920x1080");
      expect(t.defaults.targetLufs).toBe(-14);
      expect(t.defaults.truePeakDbtp).toBeLessThan(0);
    }
    expect(VIDEO_TEMPLATES.find((t) => t.id === "edit-falando-premium")?.skillSlug).toBe("edit-falando");
    expect(VIDEO_TEMPLATES.find((t) => t.id === "motion-kinetic-type")?.aspect).toBe("16:9");
  });

  test("each preview is an animated WebP in the web app's public folder", () => {
    for (const t of VIDEO_TEMPLATES) {
      const path = join(PUBLIC, t.previewUrl);
      const size = statSync(path).size;
      expect(size).toBeGreaterThan(10_000);
      expect(size).toBeLessThan(600_000);
      const bytes = readFileSync(path);
      expect(bytes.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(bytes.subarray(8, 12).toString("latin1")).toBe("WEBP");
      // Animated: an ANIM chunk and more than thirty ANMF frame chunks in the file.
      expect(bytes.includes(Buffer.from("ANIM", "latin1"))).toBe(true);
      let frames = 0;
      for (let i = bytes.indexOf("ANMF", 0, "latin1"); i >= 0; i = bytes.indexOf("ANMF", i + 4, "latin1")) {
        frames++;
      }
      expect(frames).toBeGreaterThan(30);
    }
  });

  test("list in Portuguese by default and in English when asked", () => {
    const pt = listVideoTemplates();
    expect(pt).toHaveLength(8);
    expect(pt[0]).toMatchObject({ id: "edit-falando-premium", name: "Edit Falando Premium", aspect: "9:16" });
    expect(listVideoTemplates("en-US")[0]?.name).toBe("Premium Talking Head");
    expect(listVideoTemplates("pt-BR")[1]?.name).toBe("Cortes de Live e Podcast");
  });

  test("make a block the apps draw, and refuse a style that isn't one", () => {
    const spec = videoTemplatesSpec({
      templateIds: ["promo-lancamento", "edit-falando-premium"],
      recommended: "edit-falando-premium",
      locale: "en",
    });
    const parsed = parseBlockSpec(spec);
    const part = viewBlock(compileBlock(parsed), {}, { locale: "pt-BR", thousand: "mil" }).parts[0];
    if (part?.kind !== "video_templates") throw new Error("not a card of styles");
    expect(part.items.map((x) => x.id)).toEqual(["edit-falando-premium", "promo-lancamento"]);
    expect(part.items[0]?.name).toBe("Premium Talking Head");
    expect(part.prompt).toBe("Pick a style for your video.");
    expect(() => videoTemplatesSpec({ templateIds: ["nope"] })).toThrow(/unknown template_ids/);
    expect(() => videoTemplatesSpec({ templateIds: ["corte-live-viral"], recommended: "promo-lancamento" })).toThrow(
      /recommended/,
    );
    expect(videoTemplatesSpec({}).parts[0]).toMatchObject({ type: "video_templates" });
  });
});

describe(PRESENT_VIDEO_TEMPLATES_TOOL, () => {
  let f: Fixture;
  afterEach(async () => {
    const current = f;
    f = undefined as unknown as Fixture;
    await current?.close();
  });

  const ctxOf = () =>
    ({ db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: f.general.id }) as unknown as ToolContext;
  /** The block's spec as the apps read it. */
  const specOf = async (id: string) => {
    const a = await getArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, id);
    if (a.content.kind !== "block") throw new Error("not a block");
    return parseBlockSpec(a.content.spec);
  };

  test("puts the styles under the agent's reply as a live block", async () => {
    f = await setup();
    const ctx = ctxOf();
    const tools = await createVideoTemplateToolSource(f.artifactDeps).tools(ctx);
    const present = tools.find((t) => t.name === PRESENT_VIDEO_TEMPLATES_TOOL);
    expect(present?.scope).toBe("");
    const out = await present?.execute(
      {
        template_ids: ["edit-falando-premium", "corte-live-viral", "promo-lancamento"],
        recommended: "corte-live-viral",
        prompt: "Qual estilo combina com o seu vídeo?",
      },
      ctx,
    );
    expect(out?.isError).toBeUndefined();
    const link = out?.data?.artifact as { id: string; version: number; title: string };
    expect(link.title).toBe("Estilos de edição");
    const [row] = await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.id, link.id));
    expect(row?.kind).toBe("block");
    expect(row?.inDrive).toBe(false);
    expect(row?.orgId).toBe(f.org.id);
    const part = (await specOf(link.id)).parts[0];
    expect(part).toMatchObject({
      type: "video_templates",
      prompt: "Qual estilo combina com o seu vídeo?",
      recommended: "corte-live-viral",
    });
    if (part?.type !== "video_templates") throw new Error("not a card of styles");
    expect(part.items.map((x) => x.previewUrl)).toEqual([
      "/video-templates/edit-falando-premium.webp",
      "/video-templates/corte-live-viral.webp",
      "/video-templates/promo-lancamento.webp",
    ]);
  });

  test("says what went wrong for an unknown style, and offers nothing without the Drive", async () => {
    f = await setup();
    const ctx = ctxOf();
    const [present] = await createVideoTemplateToolSource(f.artifactDeps).tools(ctx);
    const out = await present?.execute({ template_ids: ["nope"] }, ctx);
    expect(out?.isError).toBe(true);
    expect(out?.content).toContain("unknown template_ids");
    expect(await f.db.select().from(schema.artifacts)).toHaveLength(0);
    expect(await createVideoTemplateToolSource(null).tools(ctx)).toEqual([]);
  });

  test("speaks English when asked", async () => {
    f = await setup();
    const ctx = ctxOf();
    const [present] = await createVideoTemplateToolSource(f.artifactDeps).tools(ctx);
    const out = await present?.execute({ locale: "en", allow_reference: false }, ctx);
    const link = out?.data?.artifact as { id: string; title: string };
    expect(link.title).toBe("Editing styles");
    const part = (await specOf(link.id)).parts[0];
    if (part?.type !== "video_templates") throw new Error("not a card of styles");
    expect(part.items).toHaveLength(8);
    expect(part.allowReference).toBe(false);
    expect(part.items[0]?.name).toBe("Premium Talking Head");
  });
});
