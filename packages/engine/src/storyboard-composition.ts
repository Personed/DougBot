import { type StoryboardComposition, storyboardCaptionLines, storyboardLimits } from "@talos/adapters/storyboard";
import { type BlockViewPart, type ScienceSpec, scienceAxis } from "@talos/ui/blocks/spec";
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

function shortTitle(value: string) {
  const letters = [...value.replace(/\s+/gu, " ").trim()];
  return letters.length > 48 ? `${letters.slice(0, 47).join("")}…` : letters.join("");
}

/**
 * The conceptual preview of a science note: its explanation as scenes of the same caption template a timeline uses.
 * Science controls are local to the interactive block, so the export uses the note's declared starting values.
 */
export function composeScienceStoryboard(
  science: ScienceSpec,
  template: { id: string; version: number },
): StoryboardComposition {
  if (template.id !== storyboardTemplate.id || template.version !== storyboardTemplate.version) {
    throw new ValidationError("Unknown preview template", "storyboard.template");
  }
  const label = shortTitle(science.output.label);
  const x = scienceAxis(science.domain.label, science.domain.unit);
  const y = scienceAxis(science.output.label, science.output.unit);
  const frames = [
    { title: label, caption: science.summary },
    ...science.parameters.map((parameter) => ({
      title: shortTitle(parameter.label),
      caption: `${scienceAxis(parameter.label, parameter.unit)} = ${parameter.value}`,
    })),
    ...science.steps.map((caption, index) => ({ title: `${index + 1}/${science.steps.length}`, caption })),
    {
      title: label,
      caption: `${y} = ${science.formula}\n${x}: ${science.domain.min}–${science.domain.max}`,
    },
  ];
  const seconds = frames.length * 4;
  const scenes = frames.map((frame, position) => {
    if (!captionFits(frame.title, 2) || !captionFits(frame.caption, 24)) {
      throw new ValidationError("A scene's captions do not fit this template", "storyboard.caption");
    }
    return {
      position,
      seconds: 4,
      title: frame.title,
      caption: frame.caption,
      transition: "cut" as const,
      asset: null,
    };
  });
  if (scenes.length > storyboardLimits.scenes || seconds > storyboardLimits.seconds) {
    throw new ValidationError("A preview takes up to 12 scenes and 60 seconds", "storyboard.length");
  }
  return { template: storyboardTemplate, seconds, scenes };
}

type ScienceNotePart = Extract<BlockViewPart, { kind: "note" }> & { science: ScienceSpec };

export function sciencePart(parts: BlockViewPart[], key: string): ScienceNotePart | null {
  for (const part of parts) {
    if (part.key === key && part.kind === "note" && part.science) return part as ScienceNotePart;
    if ("parts" in part) {
      const found = sciencePart(part.parts, key);
      if (found) return found;
    }
  }
  return null;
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
