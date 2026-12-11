import { and, eq, schema } from "@talos/db";
import { type ArtifactActor, createFileArtifact, storedFileOfArtifact } from "./artifacts";
import {
  DESIGN_MEASURE_SCRIPT,
  type DesignFinding,
  designFindings,
  findingLines,
  type PageWork,
  readPageMeasure,
} from "./design-check";
import { NotFoundError, ValidationError } from "./errors";
import { replyThreadOf } from "./runs";
import type { ToolContext } from "./tools/types";
import { reviewVersionFile, type VideoReviewDeps } from "./video-reviews";

const { videoReviews, videoReviewVersions } = schema;

/*
 * A piece edited by its layers (doug-0010, addendum 2026-12-09, part 2): `edit_design` takes what to change on the
 * layers the agent marked `data-layer` ("Título" 48 px, another photo in "Foto", slide 4 twice) and the server does it
 * on the newest version's page, in its own browser with the page's scripts off, so what a person fixed by hand in the
 * editor stays. The page is then checked as drawn and its slides pictured there too, and it all becomes the next
 * version: the agent rewrites nothing and renders nothing for a change the team asked.
 */

/** Most changes in one call. */
export const DESIGN_EDITS = 40;
/** The largest picture put in a layer. */
const PICTURE_BYTES = 15 * 1024 * 1024;
const PICTURE_NAME = /\.(png|jpe?g|webp|avif|gif)$/i;

/** A change to a slide, or to every element of a layer (on one slide or all of them). */
export type DesignEdit =
  | { slideAction: "duplicate" | "remove"; slide: number }
  | { slideAction: "move"; slide: number; to: number }
  | {
      layer: string;
      slide?: number;
      text?: string;
      /** CSS properties set on the element itself. */
      css?: Record<string, string>;
      move?: { x: number; y: number };
      /** A picture as a data: URL (read from the agent's file). */
      image?: string;
      hidden?: boolean;
      remove?: boolean;
    };

/** The style an agent may set, each read and written as a CSS property of the element. */
const STYLE: Record<string, { css: string; read: (v: unknown) => string | null }> = {
  font_size: { css: "font-size", read: (v) => px(v, 4, 1000) },
  color: { css: "color", read: (v) => colorText(v) },
  background: { css: "background-color", read: (v) => colorText(v) },
  width: { css: "width", read: (v) => px(v, 1, 10000) },
  height: { css: "height", read: (v) => px(v, 1, 10000) },
  opacity: { css: "opacity", read: (v) => bounded(v, 0, 1) },
  font_weight: { css: "font-weight", read: (v) => bounded(v, 100, 1000, true) },
  letter_spacing: { css: "letter-spacing", read: (v) => px(v, -100, 500) },
  line_height: { css: "line-height", read: (v) => bounded(v, 0.5, 5) },
  text_align: {
    css: "text-align",
    read: (v) => (typeof v === "string" && ["left", "center", "right", "justify"].includes(v) ? v : null),
  },
  rotate: { css: "rotate", read: (v) => (bounded(v, -360, 360) === null ? null : `${v}deg`) },
};

function bounded(v: unknown, min: number, max: number, whole = false): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return null;
  return String(whole ? Math.round(v) : Math.round(v * 100) / 100);
}
const px = (v: unknown, min: number, max: number) => {
  const n = bounded(v, min, max);
  return n === null ? null : `${n}px`;
};
/** A color as CSS writes one (`#F5A524`, `rgb(…)`, `white`): the page itself says whether it is one. */
const colorText = (v: unknown) =>
  typeof v === "string" && v.trim().length > 0 && v.length <= 60 && !/[;{}<>"\\]/.test(v) ? v.trim() : null;

const SLIDE_ACTIONS = ["duplicate", "remove", "move"] as const;

/** The agent's `edits` as changes, or a refusal naming the first that isn't one. Pictures stay as file ids here. */
export function readDesignEdits(raw: unknown): (DesignEdit & { imageFile?: string })[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("Give at least one edit", "design_edit.none");
  if (raw.length > DESIGN_EDITS) {
    throw new ValidationError(`At most ${DESIGN_EDITS} edits a call`, "design_edit.too_many");
  }
  return raw.map((item, i) => {
    const n = i + 1;
    const bad = (why: string) => new ValidationError(`Edit ${n}: ${why}`, "design_edit.invalid");
    if (!item || typeof item !== "object") throw bad("not an object");
    const e = item as Record<string, unknown>;
    const slide = e.slide === undefined ? undefined : Number(e.slide);
    if (slide !== undefined && (!Number.isInteger(slide) || slide < 1)) throw bad("slide counts from 1");
    if (e.slide_action !== undefined) {
      const action = e.slide_action as (typeof SLIDE_ACTIONS)[number];
      if (!SLIDE_ACTIONS.includes(action)) throw bad("slide_action is duplicate, remove or move");
      if (slide === undefined) throw bad("slide_action needs its slide");
      if (action === "move") {
        const to = Number(e.to);
        if (!Number.isInteger(to) || to < 1) throw bad("move needs `to`, the slide's new place from 1");
        return { slideAction: action, slide, to };
      }
      return { slideAction: action, slide };
    }
    const layer = typeof e.layer === "string" ? e.layer.trim() : "";
    if (!layer || layer.length > 60) throw bad("name the layer (its data-layer)");
    const out: DesignEdit & { imageFile?: string } = { layer, ...(slide ? { slide } : {}) };
    if (e.text !== undefined) {
      if (typeof e.text !== "string" || e.text.length > 2000) throw bad("text is the layer's new words");
      out.text = e.text;
    }
    if (e.style !== undefined) {
      if (!e.style || typeof e.style !== "object") throw bad("style is an object");
      const css: Record<string, string> = {};
      for (const [key, value] of Object.entries(e.style as Record<string, unknown>)) {
        const rule = STYLE[key];
        if (!rule) throw bad(`style has no ${key} (${Object.keys(STYLE).join(", ")})`);
        const written = rule.read(value);
        if (written === null) throw bad(`${key} can't be ${JSON.stringify(value)}`);
        css[rule.css] = written;
      }
      out.css = css;
    }
    if (e.move !== undefined) {
      const m = e.move as { x?: unknown; y?: unknown } | null;
      const x = Number(m?.x ?? 0);
      const y = Number(m?.y ?? 0);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000) {
        throw bad("move is {x, y} in pixels");
      }
      out.move = { x, y };
    }
    if (e.image !== undefined) {
      if (typeof e.image !== "string" || e.image.length !== 36) throw bad("image is a picture's file id");
      out.imageFile = e.image;
    }
    if (e.hidden !== undefined) {
      if (typeof e.hidden !== "boolean") throw bad("hidden is true or false");
      out.hidden = e.hidden;
    }
    if (e.remove !== undefined) {
      if (e.remove !== true) throw bad("remove is true");
      out.remove = true;
    }
    const changes = ["text", "css", "move", "imageFile", "hidden", "remove"].filter((k) => k in out);
    if (changes.length === 0) throw bad("say what changes: text, style, move, image, hidden or remove");
    if (out.remove && changes.length > 1) throw bad("remove goes alone");
    return out;
  });
}

/**
 * Runs in the page with its scripts off, awaited: takes the edits from the script element `id` (and removes it),
 * applies them in order, takes out the server's policy and answers the page as HTML, what was done, what wasn't found,
 * what wasn't right and each slide's layers.
 */
export function designEditScript(id: string): string {
  return `(() => {
  const holder = document.getElementById(${JSON.stringify(id)});
  const edits = JSON.parse(holder.textContent);
  holder.remove();
  const SLIDE = "section.slide, [data-slide]";
  const slidesNow = () => [...document.querySelectorAll(SLIDE)].filter((s) => !(s.parentElement && s.parentElement.closest(SLIDE)));
  const nameOf = (e) => e.getAttribute("data-layer") || "";
  const find = (scope, name) => {
    const all = scope.flatMap((s) => [...s.querySelectorAll("[data-layer]")]);
    const exact = all.filter((e) => nameOf(e) === name);
    return exact.length ? exact : all.filter((e) => nameOf(e).toLowerCase() === name.toLowerCase());
  };
  const report = { done: 0, missing: [], bad: [] };
  edits.forEach((ed, i) => {
    const n = i + 1;
    const slides = slidesNow();
    if (ed.slideAction) {
      const s = slides[ed.slide - 1];
      if (!s) { report.missing.push("edit " + n + ": there is no slide " + ed.slide); return; }
      if (ed.slideAction === "duplicate") s.after(s.cloneNode(true));
      else if (ed.slideAction === "remove") {
        if (slides.length < 2) { report.bad.push("edit " + n + ": a piece keeps at least one slide"); return; }
        s.remove();
      } else {
        const target = slides[ed.to - 1];
        if (!target) { report.missing.push("edit " + n + ": there is no slide " + ed.to); return; }
        if (target !== s) (ed.to > ed.slide ? target.after(s) : target.before(s));
      }
      report.done++;
      return;
    }
    const scope = ed.slide ? slides.slice(ed.slide - 1, ed.slide) : slides;
    if (ed.slide && scope.length === 0) { report.missing.push("edit " + n + ": there is no slide " + ed.slide); return; }
    const els = find(scope, ed.layer);
    if (els.length === 0) {
      report.missing.push("edit " + n + ': no layer "' + ed.layer + '"' + (ed.slide ? " on slide " + ed.slide : ""));
      return;
    }
    for (const [prop, value] of Object.entries(ed.css || {})) {
      if ((prop === "color" || prop === "background-color") && !CSS.supports("color", value)) {
        report.bad.push("edit " + n + ': "' + value + '" is not a color');
        return;
      }
    }
    for (const el of els) {
      if (ed.remove) { el.remove(); continue; }
      if (typeof ed.text === "string") el.textContent = ed.text;
      for (const [prop, value] of Object.entries(ed.css || {})) el.style.setProperty(prop, value);
      if (ed.move) {
        const now = el.style.translate || getComputedStyle(el).translate || "none";
        const at = now === "none" ? [0, 0] : now.split(/\\s+/).map((v) => parseFloat(v) || 0);
        el.style.translate = ((at[0] || 0) + ed.move.x) + "px " + ((at[1] || 0) + ed.move.y) + "px";
      }
      if (ed.hidden === true) el.style.visibility = "hidden";
      if (ed.hidden === false) { el.style.removeProperty("visibility"); el.removeAttribute("hidden"); }
      if (ed.image) {
        const img = el.tagName === "IMG" ? el : el.querySelector("img");
        if (img) {
          img.src = ed.image;
          img.removeAttribute("srcset");
          const pic = img.closest("picture");
          if (pic) pic.querySelectorAll("source").forEach((s) => s.remove());
        } else el.style.backgroundImage = 'url("' + ed.image + '")';
      }
    }
    report.done++;
  });
  document.querySelectorAll("meta[data-dd-policy]").forEach((m) => m.remove());
  const layers = slidesNow().map((s) => [...new Set([...s.querySelectorAll("[data-layer]")].map(nameOf))].slice(0, 40));
  const doctype = document.doctype ? "<!doctype " + document.doctype.name + ">\\n" : "";
  return { html: doctype + document.documentElement.outerHTML, done: report.done, missing: report.missing, bad: report.bad, layers };
})()`;
}

/** Marks each slide for its picture and says how many there are. */
const MARK_SLIDES = `(() => {
  const SLIDE = "section.slide, [data-slide]";
  const slides = [...document.querySelectorAll(SLIDE)].filter((s) => !(s.parentElement && s.parentElement.closest(SLIDE)));
  slides.forEach((s, i) => s.setAttribute("data-dd-shot", String(i)));
  return slides.length;
})()`;

/** The edits with the page, for the edit script: a script element nothing runs, `<` written so it can't close. */
function withEdits(html: string, id: string, edits: DesignEdit[]): string {
  const json = JSON.stringify(edits).replace(/</g, "\\u003c");
  return `${html}\n<script type="application/json" id="${id}">${json}</script>`;
}

interface EditAnswer {
  html: string;
  done: number;
  missing: string[];
  bad: string[];
  layers: string[][];
}

function readEditAnswer(raw: unknown): EditAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  if (typeof r.html !== "string" || typeof r.done !== "number") return null;
  return {
    html: r.html,
    done: r.done,
    missing: strings(r.missing),
    bad: strings(r.bad),
    layers: Array.isArray(r.layers) ? r.layers.map(strings) : [],
  };
}

/** Each slide's layers, for an agent that named one the page doesn't have. */
const layerLines = (layers: string[][]) =>
  layers
    .slice(0, 20)
    .map((names, i) => `- Slide ${i + 1}: ${names.length ? names.map((n) => `"${n}"`).join(", ") : "no layers"}`)
    .join("\n");

/** What the server's browser made of the edits: the page, its slides' pictures and what the check found. */
export interface EditedPiece {
  html: string;
  pictures: Uint8Array[];
  findings: DesignFinding[];
}

/**
 * The edits done on `html` in the server's browser: applied with the page's scripts off, then the page opened as it
 * will be seen, checked and pictured slide by slide. Refused with what wasn't found or right, or what must be fixed.
 */
export async function editDesignPage(
  pageWork: NonNullable<VideoReviewDeps["pageMeasurer"]>["pageWork"],
  html: string,
  edits: DesignEdit[],
): Promise<EditedPiece> {
  if (!pageWork) throw new ValidationError("This server can't edit pieces: change the page and send it again");
  const id = `dd-edits-${crypto.randomUUID()}`;
  type Outcome = { refused: string } | EditedPiece;
  const outcome = await pageWork<Outcome>(async (page: PageWork) => {
    if (!(await page.open(withEdits(html, id, edits), false))) return { refused: "The page didn't open" };
    const answer = readEditAnswer(await page.eval(designEditScript(id)));
    if (!answer) return { refused: "The page didn't take the edits" };
    if (answer.missing.length > 0 || answer.bad.length > 0) {
      return {
        refused: `Nothing was changed:\n${[...answer.missing, ...answer.bad].map((l) => `- ${l}`).join("\n")}\nThe page's layers:\n${layerLines(answer.layers)}`,
      };
    }
    if (!(await page.open(answer.html, true))) return { refused: "The edited page didn't open" };
    const measure = readPageMeasure(await page.eval(DESIGN_MEASURE_SCRIPT));
    const count = Number(await page.eval(MARK_SLIDES));
    if (!Number.isInteger(count) || count < 1) return { refused: 'The page has no `<section class="slide">` left' };
    const findings = measure ? designFindings(measure, count) : [];
    if (findings.some((f) => f.level === "fix")) {
      return {
        refused: `Nothing was sent: with these edits the piece has things to fix:\n${findingLines(findings)}\nAdjust the edits (or mark what is on purpose data-check="off") and try again.`,
      };
    }
    const pictures: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const shot = await page.shot(`[data-dd-shot="${i}"]`);
      if (!shot) return { refused: `Slide ${i + 1} couldn't be pictured` };
      pictures.push(shot);
    }
    return { html: answer.html, pictures, findings };
  });
  if (!outcome) throw new ValidationError("The server's browser couldn't work on the page now: try again shortly");
  if ("refused" in outcome) throw new ValidationError(outcome.refused, "design_edit.refused");
  return outcome;
}

/** The review's newest page and how to name its files, for the agent that sent it. */
async function editableVersion(deps: VideoReviewDeps, orgId: string, agentId: string, reviewId: string) {
  const [review] = await deps.db
    .select()
    .from(videoReviews)
    .where(and(eq(videoReviews.orgId, orgId), eq(videoReviews.id, reviewId)));
  if (review?.medium !== "design") throw new NotFoundError("No such design review");
  if (review.agentId !== agentId) {
    throw new ValidationError("This review is another agent's piece", "video_review.not_yours");
  }
  if (review.status === "approved" || review.status === "archived") {
    throw new ValidationError(
      `This piece is ${review.status === "approved" ? "approved" : "archived"}: a change is a new piece`,
      "design_edit.closed",
    );
  }
  const [version] = await deps.db
    .select()
    .from(videoReviewVersions)
    .where(and(eq(videoReviewVersions.reviewId, review.id), eq(videoReviewVersions.version, review.version)));
  if (!version?.sourceArtifactId) {
    throw new ValidationError(
      "The newest version has no page to edit: send the page with send_design_for_review",
      "design_edit.no_page",
    );
  }
  const file = await reviewVersionFile(deps, orgId, version.sourceArtifactId);
  const object = file ? await file.store.get(file.blobKey) : null;
  if (!object) throw new NotFoundError("The page of the newest version was removed", "video_review.file_removed");
  return { review, html: new TextDecoder().decode(object.body) };
}

/** Pictures named by file id, read as data: URLs the page carries inlined. */
async function picturesOf(
  deps: VideoReviewDeps,
  actor: ArtifactActor,
  orgId: string,
  edits: (DesignEdit & { imageFile?: string })[],
): Promise<DesignEdit[]> {
  const out: DesignEdit[] = [];
  for (const edit of edits) {
    const { imageFile, ...rest } = edit as DesignEdit & { imageFile?: string };
    if (!imageFile) {
      out.push(rest as DesignEdit);
      continue;
    }
    const file = await storedFileOfArtifact(deps.artifacts, actor, orgId, imageFile);
    if (!PICTURE_NAME.test(file.name))
      throw new ValidationError(`${file.name} is not a picture`, "design_edit.invalid");
    if (file.size > PICTURE_BYTES) {
      throw new ValidationError(`${file.name} is larger than 15 MB: use a lighter picture`, "design_edit.invalid");
    }
    const stored = await reviewVersionFile(deps, orgId, imageFile);
    const object = stored ? await stored.store.get(stored.blobKey) : null;
    if (!object) throw new NotFoundError(`${file.name} is missing`);
    const type = object.contentType?.startsWith("image/") ? object.contentType : "image/png";
    out.push({ ...rest, image: `data:${type};base64,${Buffer.from(object.body).toString("base64")}` } as DesignEdit);
  }
  return out;
}

/** The changes made, stored as the agent's files and returned as the next version's page and slides. */
export async function editDesign(
  deps: VideoReviewDeps,
  ctx: Pick<ToolContext, "orgId" | "agentId" | "runId" | "channelId" | "threadRootId" | "triggerMessageId">,
  input: { reviewId: string; edits: unknown },
): Promise<{ reviewId: string; sourceArtifactId: string; pages: string[]; findings: DesignFinding[] }> {
  const actor: ArtifactActor = {
    type: "agent",
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
    runId: ctx.runId,
  };
  const asked = readDesignEdits(input.edits);
  const { review, html } = await editableVersion(deps, ctx.orgId, ctx.agentId, input.reviewId);
  const edits = await picturesOf(deps, actor, ctx.orgId, asked);
  const piece = await editDesignPage(deps.pageMeasurer?.pageWork?.bind(deps.pageMeasurer), html, edits);
  const next = review.version + 1;
  const name = `${(review.title || "peca").slice(0, 60)} v${next}`;
  const page = await createFileArtifact(deps.artifacts, actor, ctx.orgId, {
    title: name,
    name: `${name}.html`,
    bytes: new TextEncoder().encode(piece.html),
    contentType: "text/html",
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
  });
  const pages: string[] = [];
  for (const [i, bytes] of piece.pictures.entries()) {
    const slide = String(i + 1).padStart(2, "0");
    const made = await createFileArtifact(deps.artifacts, actor, ctx.orgId, {
      title: `${name} · ${slide}`,
      name: `${name} ${slide}.png`,
      bytes,
      contentType: "image/png",
      channelId: ctx.channelId,
      threadId: replyThreadOf(ctx),
    });
    pages.push(made.id);
  }
  return { reviewId: review.id, sourceArtifactId: page.id, pages, findings: piece.findings };
}
