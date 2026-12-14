import type { MediaGenerationFact } from "../api/types";

/** What a generated file's frame says under it, as its reply's link carries it (`meta.artifacts[].generation`). */
export type GenerationLook = Pick<
  MediaGenerationFact,
  "kind" | "model" | "quality" | "aspect" | "seconds" | "credits" | "createdAt"
>;

const textOrNull = (v: unknown) => (typeof v === "string" && v ? v : null);

/**
 * How a reply's file was made, read from its link (ADR doug-0011): its frame shows from the first paint, before (and
 * without) the file's details. Null for any other file, or a link an older server wrote.
 */
export function generationLookOf(ref: unknown): GenerationLook | null {
  const g = ref && typeof ref === "object" ? (ref as { generation?: unknown }).generation : null;
  if (!g || typeof g !== "object") return null;
  const x = g as Record<string, unknown>;
  if ((x.kind !== "image" && x.kind !== "video") || typeof x.model !== "string" || !x.model) return null;
  if (typeof x.credits !== "number" || typeof x.createdAt !== "string") return null;
  return {
    kind: x.kind,
    model: x.model,
    quality: textOrNull(x.quality),
    aspect: textOrNull(x.aspect),
    seconds: typeof x.seconds === "number" ? x.seconds : null,
    credits: x.credits,
    createdAt: x.createdAt,
  };
}
