import { type StoryboardComposition, storyboardCaptionLines, storyboardLimits } from "@talos/adapters/storyboard";
import type { BlockViewPart } from "@talos/ui/blocks/spec";
import { ValidationError } from "./errors";

export const storyboardTemplate = { id: "portrait-captions", version: 1 } as const;

const durationError = () =>
  new ValidationError("Use consecutive positive scene ranges starting at zero", "storyboard.duration");

function timeOf(value: string) {
  const clock = /^(?:(\d{1,2}):([0-5]\d)|(\d{1,3})s?)$/.exec(value);
  if (!clock) throw durationError();
  return clock[3] !== undefined ? Number(clock[3]) : Number(clock[1]) * 60 + Number(clock[2]);
}

function captionFits(value: string, lines: number) {
  return (
    !/[\p{Cc}]/u.test(value.replaceAll("\r\n", "\n").replaceAll("\n", "")) &&
    storyboardCaptionLines(value).length <= lines
  );
}

export function composeStoryboard(
  timeline: Extract<BlockViewPart, { kind: "timeline" }>,
  template: { id: string; version: number },
): StoryboardComposition {
  if (template.id !== storyboardTemplate.id || template.version !== storyboardTemplate.version) {
    throw new ValidationError("Unknown preview template", "storyboard.template");
  }
  const tooLong = () => new ValidationError("A preview takes up to 12 scenes and 60 seconds", "storyboard.length");
  if (!timeline.items.length || timeline.items.length > storyboardLimits.scenes) throw tooLong();
  if (timeline.previewUrl) {
    throw new ValidationError("External media is not supported in previews", "storyboard.unsupported_media");
  }
  let seconds = 0;
  const scenes = timeline.items.map((item, position) => {
    const range = /^\s*([^–—-]+)\s*[-–—]\s*([^–—-]+)\s*$/.exec(item.time);
    if (!range?.[1] || !range[2]) throw durationError();
    const from = timeOf(range[1].trim());
    const to = timeOf(range[2].trim());
    if (from !== seconds || to <= from) throw durationError();
    const title = item.stage;
    const caption = item.screen || item.text;
    if (!captionFits(title, 2) || !captionFits(caption, 24)) {
      throw new ValidationError("A scene's captions do not fit this template", "storyboard.caption");
    }
    seconds = to;
    return { position, seconds: to - from, title, caption, transition: "cut" as const, asset: null };
  });
  if (seconds > storyboardLimits.seconds) throw tooLong();
  return { template: storyboardTemplate, seconds, scenes };
}

export function storyboardPart(
  parts: BlockViewPart[],
  key: string,
): Extract<BlockViewPart, { kind: "timeline" }> | null {
  for (const part of parts) {
    if (part.key === key && part.kind === "timeline") return part;
    if ("parts" in part) {
      const found = storyboardPart(part.parts, key);
      if (found) return found;
    }
  }
  return null;
}
