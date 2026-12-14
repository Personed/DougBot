import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blockOpenPhone } from "@talos/client/lib/block-open";
import {
  type BlockSpec,
  buildPipelineSteps,
  CONTENT_KINDS,
  classifyContentBlock,
  isApprovalAction,
  PIPELINE_STAGES,
  pipelineWords,
} from "@talos/ui/blocks/spec";

// A content block's next step on the phone (docs/adr/doug-0152-jev-content-pipeline.md): the places its card opens,
// the shared words it draws (ui-polish rule 21), and the phone's own rules for the file that draws it.

const read = (path: string) => readFileSync(join(import.meta.dir, "../..", path), "utf8");
const spec = (parts: unknown[]) => ({ parts }) as unknown as BlockSpec;

/** Every word a value holds: strings as they are, functions called with a few sample arguments. */
function wordsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function")
    return [0, 1, 2, 12].flatMap((n) => [value(n), value("Rosa"), value(null)]).filter((x) => typeof x === "string");
  if (value && typeof value === "object") return Object.values(value).flatMap(wordsIn);
  return [];
}

const noSemicolonOrDash = (words: string[]) => words.filter((w) => w.includes(";") || w.includes("—"));

describe("the linked card opens where it is", () => {
  test("a card on a client's board opens on the card itself", () => {
    const cardId = "5b0e8f8e-2c4a-4f0e-9a51-6d1f1c2b3a4d";
    expect(blockOpenPhone({ place: "portal", id: "cafe-aurora", sub: cardId })).toEqual({
      kind: "app",
      path: `/portal/card/${cardId}`,
      search: { client: "cafe-aurora" },
    });
    expect(blockOpenPhone({ place: "portal", id: "cafe-aurora", sub: "c-1a2b3c" })).toEqual({
      kind: "app",
      path: "/portal/card/c-1a2b3c",
      search: { client: "cafe-aurora" },
    });
  });

  test("a client without a card opens its board, and nothing that isn't an id reaches a route", () => {
    expect(blockOpenPhone({ place: "portal", id: "cafe-aurora" })).toEqual({
      kind: "app",
      path: "/portal/client/cafe-aurora",
    });
    expect(blockOpenPhone({ place: "portal", id: "cafe-aurora", sub: "../x" })).toEqual({
      kind: "app",
      path: "/portal/client/cafe-aurora",
    });
    expect(blockOpenPhone({ place: "portal", id: "Not A Slug" })).toEqual({ kind: "app", path: "/portal" });
  });

  test("the card's task opens by its number", () => {
    expect(blockOpenPhone({ place: "task", id: "42" })).toEqual({ kind: "app", path: "/issues/42" });
    expect(blockOpenPhone({ place: "task", id: "x42" })).toEqual({ kind: "app", path: "/issues" });
  });
});

describe("what a block holds and when a button approves it", () => {
  test("content goes on, a calculator does not", () => {
    const carousel = classifyContentBlock(spec([{ type: "slides", items: [] }]));
    expect(carousel.applicable).toBe(true);
    expect(carousel.contentKind).toBe("carousel");
    const reel = classifyContentBlock(spec([{ type: "timeline", items: [] }]));
    expect(reel.contentKind).toBe("reel");
    expect(classifyContentBlock(spec([{ type: "text", text: "Total" }])).applicable).toBe(false);
  });

  test("an approval, never a request for changes", () => {
    expect(isApprovalAction("Aprovar e mandar pra Rosa")).toBe(true);
    expect(isApprovalAction("Fechar", "Aprovado, pode subir no card")).toBe(true);
    expect(isApprovalAction("Approve")).toBe(true);
    expect(isApprovalAction("Pedir ajustes")).toBe(false);
    expect(isApprovalAction("Outra versão")).toBe(false);
  });
});

describe("the words have no semicolons and no em dashes (ui-polish rule 21)", () => {
  test("every word of the panel, in both languages", () => {
    for (const locale of ["pt-BR", "en"]) {
      const words = wordsIn(pipelineWords(locale));
      expect(words.length).toBeGreaterThan(50);
      expect(noSemicolonOrDash(words)).toEqual([]);
    }
  });

  test("every step of every kind of content, done, current and ahead", () => {
    for (const locale of ["pt-BR", "en"])
      for (const kind of CONTENT_KINDS)
        for (const stage of PIPELINE_STAGES)
          for (const approved of [false, true]) {
            const steps = buildPipelineSteps(kind, stage, approved, locale, "Rosa");
            expect(steps).toHaveLength(4);
            expect(steps.filter((s) => s.status === "current").length).toBeLessThanOrEqual(1);
            expect(noSemicolonOrDash(steps.flatMap((s) => [s.label, s.ownerHint ?? ""]))).toEqual([]);
          }
  });

  test("approving moves the current step one on", () => {
    const before = buildPipelineSteps("carousel", "copy", false, "pt-BR");
    const after = buildPipelineSteps("carousel", "copy", true, "pt-BR");
    expect(before.map((s) => s.status)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(after.map((s) => s.status)).toEqual(["done", "current", "upcoming", "upcoming"]);
  });
});

describe("the phone's rules for the panel", () => {
  const panel = read("src/features/blocks/BlockPipeline.tsx");
  const block = read("src/features/blocks/SpecBlock.tsx");
  const web = read("../web/src/components/blocks/SpecBlock.tsx");
  const live = read("src/features/blocks/LiveBlock.tsx");

  test("it draws with the shared words and says a model's words without a semicolon or an em dash", () => {
    expect(panel).toContain("pipelineWords(i18n.language)");
    expect(panel).toContain("calm(rec.headline)");
    expect(panel).toContain("calm(rec.reason)");
    // The source has no em dash anywhere but the one the cleaner replaces.
    expect(panel.split("—").length - 1).toBe(1);
  });

  test("its lone main button takes the card's width (rule 23)", () => {
    expect(panel).toMatch(/<Button\s+variant="primary"\s+wide\b/);
  });

  test("it keeps still and native (rules 66 and 67)", () => {
    expect(panel).not.toMatch(/from "@expo\/ui/);
    expect(panel).not.toMatch(
      /react-native-reanimated|useFrameCallback|@shopify\/react-native-skia|BlurView|GlassView|withRepeat/,
    );
  });

  test("the block asks for the plan only while its card is open, never while an approval is on its way", () => {
    expect(panel).toContain("useBlockPipelinePlan(orgId, id, version, cardOpen && !approving, rev)");
    expect(block).toContain("rev={values.rev}");
  });

  test("a block's buttons still speak, and an approval is kept before the message wakes the agent", () => {
    const say = block.slice(block.indexOf("const say: SayFn = async ("), block.indexOf("const approveWork = async ("));
    expect(say).toContain("reply.mutate(");
    expect(say).toContain("isApprovalAction(label");
    expect(say.indexOf("await approveWork(")).toBeGreaterThan(-1);
    expect(say.indexOf("await approveWork(")).toBeLessThan(say.indexOf("reply.mutate("));
    expect(block).toContain("approve.mutateAsync(");
    expect(block).toContain("copy.say(b.key, b.say, b.label)");
    // The panel comes after the cut block and its "more" button.
    expect(block.indexOf("<BlockPipeline")).toBeGreaterThan(block.indexOf("styles.more"));
    expect(block.indexOf("<BlockPipeline")).toBeGreaterThan(block.indexOf("styles.cut"));
  });

  test("every studio part approves as on the web: the same parts, the same keys, the same labels", () => {
    const parity = [
      ".commit`, p.commitLabel)",
      ".approve`, p.approveLabel)",
      ".send`, p.approveLabel)",
      "say(devKey, p.developSay, p.developLabel, true)",
      "say(schedKey, p.scheduleSay, p.scheduleLabel ?? undefined, true)",
    ];
    for (const line of parity) {
      expect(block).toContain(line);
      expect(web).toContain(line);
    }
    for (const part of ["ScheduleGridPart", "ArtReviewPart", "ChannelDraftPart"])
      expect(block).toMatch(new RegExp(`<${part}[^>]*copy=\\{approving\\(copy,`));
  });

  test("the block's title reaches the reading of what it holds, as on the server", () => {
    expect(block).toContain("classifyContentBlock(parseBlockSpec(raw), title)");
    expect(live.match(/<SpecBlock\b[^>]*title=\{a\.title\}/g)).toHaveLength(2);
  });

  test("the card's title fits the server's 120, and a card may go on no week", () => {
    expect(panel).toContain("maxLength={120}");
    expect(panel).not.toContain("maxLength={160}");
    expect(panel).toContain("label={board.noList}");
    expect(panel).toContain("listId: listId ?? undefined");
  });

  test("approving again never makes a second card, and the client's approval is never ticked for the person", () => {
    expect(panel).toMatch(
      /a === "handoff_and_card" \|\| a === "create_card_only"\) && reusedCard \? \{ cardId: reusedCard \}/,
    );
    expect(panel).toContain("picks.sendToClient ?? false");
    // A card the plan only guesses is never drawn as the block's own.
    expect(panel).toContain("plan.linkedCard.id === persisted?.cardId");
  });

  test("a changed request is a new one: its id follows what is asked", () => {
    expect(panel).toContain("request.current?.said !== said");
    expect(panel).not.toContain("requestId.current ??=");
  });
});
