import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileBlock, copyStudioWords, parseBlockSpec, viewBlock } from "@talos/ui/blocks/spec";

const mobileWords = { locale: "pt-BR", thousand: "mil" };
const ROOT = join(import.meta.dir, "../..");

describe("Mobile creative & ops Live Block studio (ADR doug-0138)", () => {
  test("parses, compiles and evaluates all 12 studio primitives consistently on mobile", () => {
    const spec = parseBlockSpec({
      compute: {
        total: "round(escopo * (1 - desconto / 100), 0)",
        cpl: "round(verba / 30, 0)",
      },
      parts: [
        { type: "tags", items: ["Estúdio Móvel", "CHESS"] },
        {
          type: "hooks",
          name: "gancho",
          collaborative: true,
          items: [
            { angle: "Dor", text: "Gancho 1", recommended: true },
            { angle: "Prova", text: "Gancho 2" },
          ],
        },
        {
          type: "ideas",
          name: "pautas",
          collaborative: true,
          items: [{ id: "i1", format: "Carrossel", title: "Ideia A", selected: true }],
        },
        {
          type: "slides",
          editable: true,
          preview: "instagram",
          account: "@cafeaurora",
          items: [{ tag: "Capa", title: "{gancho}", art: "macro" }],
        },
        {
          type: "timeline",
          reviewable: true,
          teleprompter: true,
          durationSec: 30,
          items: [
            { time: "00-05s", stage: "Gancho", text: "Abertura." },
            { time: "05-30s", stage: "Prova", text: "Desenvolvimento." },
          ],
        },
        {
          type: "schedule_grid",
          account: "@cafeaurora",
          days: ["Seg", "Ter"],
          items: [{ id: "s1", day: "Seg", title: "Post S1", format: "Foto", selected: true }],
        },
        {
          type: "art_review",
          safeZone: true,
          variants: [{ id: "v1", label: "Capa A", title: "{gancho}" }],
        },
        {
          type: "ad_preview",
          account: "@cafeaurora",
          headline: "{gancho}",
          metrics: [{ label: "CPL", value: "cpl", format: "brl" }],
        },
        {
          type: "channel_draft",
          channel: "whatsapp",
          text: "Convite pronto",
          tones: [{ label: "Direto", text: "Vai?" }],
        },
        {
          type: "meeting_actions",
          decisions: ["Aprovar lote"],
          items: [{ id: "m1", text: "Publicar terça", owner: "Rosa", due: "Ter", selected: true }],
        },
        {
          type: "scope_builder",
          name: "escopo",
          items: [{ id: "k1", title: "Pack Mensal", price: 3000, selected: true }],
        },
        { type: "slider", name: "desconto", label: "Desc", min: 0, max: 20, value: 10, format: "pct" },
        { type: "slider", name: "verba", label: "Verba", min: 300, max: 3000, value: 900, format: "brl" },
        {
          type: "compare",
          name: "cmp",
          selectable: true,
          left: { id: "l", title: "A" },
          right: { id: "r", title: "B" },
        },
        {
          type: "checklist",
          items: [{ id: "c1", text: "Revisar áudio", owner: "Sony", status: "done" }],
        },
        {
          type: "references",
          items: [{ id: "r1", source: "IG", title: "Ref", url: "https://example.com", saved: true }],
        },
      ],
    });

    const view = viewBlock(compileBlock(spec), { cmp: "r" }, mobileWords);
    expect(view.errors).toEqual([]);
    expect(view.values.total).toBe(2700);
    expect(view.values.cpl).toBe(30);
    expect(view.parts.map((p) => p.kind)).toEqual([
      "tags",
      "hooks",
      "ideas",
      "slides",
      "timeline",
      "schedule_grid",
      "art_review",
      "ad_preview",
      "channel_draft",
      "meeting_actions",
      "scope_builder",
      "slider",
      "slider",
      "compare",
      "checklist",
      "references",
    ]);
    const words = copyStudioWords("pt-BR");
    expect(words.showSafeZone).toBe("Mostrar Safe Zone");
  });

  test("mobile StudioParts and SpecBlock wire every new block kind and preserve card cut stability", () => {
    const mobileSpec = readFileSync(join(ROOT, "src/features/blocks/SpecBlock.tsx"), "utf8");
    const mobileStudio = readFileSync(join(ROOT, "src/features/blocks/StudioParts.tsx"), "utf8");
    const mobileLive = readFileSync(join(ROOT, "src/features/blocks/LiveBlock.tsx"), "utf8");

    for (const kind of [
      "schedule_grid",
      "art_review",
      "ad_preview",
      "channel_draft",
      "meeting_actions",
      "scope_builder",
      "compare",
      "checklist",
      "references",
    ]) {
      expect(mobileSpec).toContain(`case "${kind}":`);
    }
    expect(mobileSpec).toContain("keptHeightAfter");
    expect(mobileSpec).toContain("capped ? (tall ? styles.cut : styles.unmeasured)");
    expect(mobileStudio).toContain("ScheduleGridPart");
    expect(mobileStudio).toContain("ArtReviewPart");
    expect(mobileStudio).toContain("ScopeBuilderPart");
    expect(mobileStudio).toContain("openLink");
    expect(mobileLive).toContain("BlockSkeleton");
    expect(mobileLive).toContain("useStillMotion");
  });
});
