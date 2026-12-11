import type { BrandInput, BrandView, TeamTemplate } from "../api/types";

/**
 * The Doug team's template on the web and the phone (docs/adr/doug-0030-time-doug.md), platform-neutral: the id its
 * card answers to, the agents the person may uncheck, and the QG de Tráfego's team, which opens under its MARK.
 */

/** The template's id in the gallery (the server's `DOUG_TEMPLATE`). */
export const DOUG_TEMPLATE = "doug";

/** Whether a template is the Doug team's (`members` says who it holds). */
export const isDougTemplate = (t: { id: string } | null | undefined): boolean => t?.id === DOUG_TEMPLATE;

/** The Doug template of a gallery list, or null (a server older than the Doug team). */
export const dougOf = (templates: readonly TeamTemplate[]): TeamTemplate | null =>
  templates.find(isDougTemplate) ?? null;

/** "Sua marca" (docs/adr/doug-0030-time-doug.md): the shape the step saves and shows back, and its own helpers. */
export type { BrandInput, BrandView };

/**
 * What a brand's step needs before saving: a company's name and a tone, tapped or in the person's own words. Null when
 * it may be saved; otherwise the field that is missing, so the step says which.
 */
export function brandMissing(input: Pick<BrandInput, "company" | "tones" | "tone">): "company" | "tone" | null {
  if ((input.company ?? "").trim() === "") return "company";
  const tapped = (input.tones ?? []).length > 0;
  const written = (input.tone ?? "").trim() !== "";
  return tapped || written ? null : "tone";
}
