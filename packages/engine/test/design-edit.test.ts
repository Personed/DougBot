import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  createDesignReviewToolSource,
  createFileArtifact,
  DESIGN_MEASURE_SCRIPT,
  decideVideoReview,
  designEditScript,
  designSource,
  getVideoReview,
  type PageWork,
  readDesignEdits,
  sendDesignForReview,
  type VideoReviewDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** A piece edited by its layers on the server (doug-0010, addendum 2026-12-09, part 2). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const PAGE = `<!doctype html><html><body>
<section class="slide"><h1 data-layer="Título">Venda</h1></section>
<section class="slide"><p data-layer="Texto">Segunda</p></section></body></html>`;
const EDITED = PAGE.replace("Venda", "Promoção");

const text = (over: Record<string, unknown> = {}) => ({
  t: "Promoção",
  layer: "Título",
  box: [80, 300, 400, 100],
  cut: false,
  clipped: false,
  font: "Inter",
  size: 80,
  color: [255, 255, 255, 1],
  bg: [16, 16, 16],
  deco: false,
  parent: -1,
  ...over,
});

/** The server's browser, scripted: what the edit answers, what the check measures, how many slides it pictures. */
function fakeBrowser(answer: { missing?: string[]; measured?: unknown; slides?: number } = {}) {
  const opened: { html: string; scripts: boolean }[] = [];
  const pageWork = async <T>(work: (page: PageWork) => Promise<T>) =>
    work({
      async open(html, scripts) {
        opened.push({ html, scripts });
        return true;
      },
      async eval(script) {
        if (script === DESIGN_MEASURE_SCRIPT) {
          return (
            answer.measured ?? {
              slides: [
                { w: 1080, h: 1350, texts: [text()] },
                { w: 1080, h: 1350, texts: [] },
              ],
            }
          );
        }
        if (script.includes("dd-edits-")) {
          return { html: EDITED, done: 1, missing: answer.missing ?? [], bad: [], layers: [["Título"], ["Texto"]] };
        }
        return answer.slides ?? 2;
      },
      async shot() {
        return PNG;
      },
    });
  return { opened, measurer: { measurePage: async () => null, pageWork } };
}

const ctx = () => ({
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: crypto.randomUUID(),
  channelId: f.general.id,
  threadRootId: "",
  triggerMessageId: "",
});

async function sentPiece(deps: VideoReviewDeps) {
  const file = (name: string, bytes: Uint8Array, contentType: string) =>
    createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: name,
      name,
      bytes,
      contentType,
      channelId: f.general.id,
    });
  const s1 = await file("01.png", PNG, "image/png");
  const s2 = await file("02.png", PNG, "image/png");
  const page = await file("peca.html", new TextEncoder().encode(PAGE), "text/html");
  return sendDesignForReview(deps, ctx(), { pages: [s1.id, s2.id], sourceArtifactId: page.id, title: "Carrossel" });
}

const editTool = async (deps: VideoReviewDeps) =>
  (await createDesignReviewToolSource(deps).tools({ ...ctx(), background: false } as never)).find(
    (t) => t.name === "edit_design",
  );

describe("edit_design", () => {
  test("edits are read strictly: a layer's change, a slide's, and nothing else", () => {
    expect(
      readDesignEdits([
        { layer: "Título", slide: 1, text: "Oi", style: { font_size: 48, color: "#fff", rotate: 5 } },
        { slide_action: "move", slide: 3, to: 1 },
        { layer: "Selo", remove: true },
      ]),
    ).toEqual([
      { layer: "Título", slide: 1, text: "Oi", css: { "font-size": "48px", color: "#fff", rotate: "5deg" } },
      { slideAction: "move", slide: 3, to: 1 },
      { layer: "Selo", remove: true },
    ]);
    for (const bad of [
      [],
      [{ layer: "Título" }],
      [{ layer: "Título", style: { font_size: 2 } }],
      [{ layer: "Título", style: { margin: 4 } }],
      [{ layer: "Título", style: { color: "red; background:url(x)" } }],
      [{ layer: "Título", remove: true, text: "x" }],
      [{ slide_action: "move", slide: 1 }],
      [{ slide_action: "flip", slide: 1 }],
      [{ layer: "Título", slide: 0, text: "x" }],
    ]) {
      expect(() => readDesignEdits(bad)).toThrow();
    }
  });

  test("the edit script is one expression that parses, its id quoted", () => {
    const script = designEditScript('x"); alert(1); ("');
    expect(script).toContain(JSON.stringify('x"); alert(1); ("'));
    expect(() => new Function(`return ${script}`)).not.toThrow();
  });

  test("the server edits the newest page with its scripts off, checks and pictures it: the next version", async () => {
    f = await setup();
    const browser = fakeBrowser();
    const deps: VideoReviewDeps = {
      db: f.db,
      pubsub: f.pubsub,
      artifacts: f.artifactDeps,
      engines: () => [],
      publicUrl: "https://doug.example",
      pageMeasurer: browser.measurer,
    };
    const sent = await sentPiece(deps);
    const tool = await editTool(deps);
    const out = await tool?.execute(
      { review_id: sent.review.id, edits: [{ layer: "Título", text: "Promoção" }], note: "título novo" },
      ctx() as never,
    );
    expect(out?.isError).toBeUndefined();
    expect(out?.content).toContain("Version 2 in review");
    expect(out?.content).toContain("2 slides");
    // First the edit, scripts off, with the edits carried as data; then the page as it will be seen.
    expect(browser.opened.map((o) => o.scripts)).toEqual([false, true]);
    expect(browser.opened[0]?.html).toContain(`"layer":"Título"`);
    expect(browser.opened[1]?.html).toBe(EDITED);
    const view = await getVideoReview(deps, f.owner.id, f.org.id, sent.review.id);
    expect(view.versions).toHaveLength(2);
    expect(view.versions[1]?.pages).toHaveLength(2);
    expect(await designSource(deps, f.owner.id, f.org.id, sent.review.id, 2)).toBe(EDITED);
  });

  test("a layer not found, a fix in the result, or an approved piece change nothing", async () => {
    f = await setup();
    const make = (answer: Parameters<typeof fakeBrowser>[0]): VideoReviewDeps => ({
      db: f.db,
      pubsub: f.pubsub,
      artifacts: f.artifactDeps,
      engines: () => [],
      publicUrl: "https://doug.example",
      pageMeasurer: fakeBrowser(answer).measurer,
    });
    const deps = make({});
    const sent = await sentPiece(deps);
    const edit = async (d: VideoReviewDeps) =>
      (await editTool(d))?.execute(
        { review_id: sent.review.id, edits: [{ layer: "Logo", hidden: true }] },
        ctx() as never,
      );

    const missing = await edit(make({ missing: ['edit 1: no layer "Logo"'] }));
    expect(missing?.isError).toBe(true);
    expect(missing?.content).toContain('no layer "Logo"');
    expect(missing?.content).toContain('- Slide 1: "Título"');

    const cut = await edit(
      make({
        measured: {
          slides: [
            { w: 1080, h: 1350, texts: [text({ cut: true })] },
            { w: 1080, h: 1350, texts: [] },
          ],
        },
      }),
    );
    expect(cut?.isError).toBe(true);
    expect(cut?.content).toContain("runs past the slide's edge");

    const [row] = await f.db.select().from(schema.videoReviews).where(eq(schema.videoReviews.id, sent.review.id));
    expect(row?.version).toBe(1);

    await decideVideoReview(deps, f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    const closed = await edit(deps);
    expect(closed?.isError).toBe(true);
    expect(closed?.content).toContain("approved: a change is a new piece");
  });

  test("offered only where the server's browser can edit pages", async () => {
    f = await setup();
    const base: VideoReviewDeps = {
      db: f.db,
      pubsub: f.pubsub,
      artifacts: f.artifactDeps,
      engines: () => [],
      publicUrl: "https://doug.example",
    };
    const names = async (d: VideoReviewDeps) =>
      (await createDesignReviewToolSource(d).tools({ ...ctx(), background: false } as never)).map((t) => t.name);
    expect(await names(base)).toEqual(["send_design_for_review"]);
    expect(await names({ ...base, pageMeasurer: { measurePage: async () => null } })).toEqual([
      "send_design_for_review",
    ]);
    expect(await names({ ...base, pageMeasurer: fakeBrowser().measurer })).toEqual([
      "send_design_for_review",
      "edit_design",
    ]);
  });
});
