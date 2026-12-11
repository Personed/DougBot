import type { TFunction } from "i18next";
import { joinNames } from "./format";

/**
 * Pages that hid instructions for AI agents (ADR 0117, addendum): the sites a reply's run read them on, as the
 * message carries them (`meta.hiddenInstructions`, written by the server). The apps say it in one quiet line under the
 * reply.
 */

/** The most sites one line names (the server keeps no more). */
const MAX_SITES = 5;
/** A host and nothing else: a message that says more than a site's name is not believed. */
const HOST = /^(?:\[[0-9a-f:.]{2,60}\]|[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63}){0,20})$/;

/** The sites on a message, checked: each once. */
export function hiddenSitesOf(meta: unknown): string[] {
  const list = (meta as { hiddenInstructions?: unknown } | null | undefined)?.hiddenInstructions;
  if (!Array.isArray(list)) return [];
  const hosts = list.filter((h): h is string => typeof h === "string" && h.length <= 253 && HOST.test(h));
  return [...new Set(hosts)].slice(0, MAX_SITES);
}

/** "example.com had hidden instructions for AI agents. They were ignored.", or null when there is nothing to say. */
export function hiddenInstructionsLine(t: TFunction, meta: unknown): string | null {
  const sites = hiddenSitesOf(meta);
  if (sites.length === 0) return null;
  return t("hiddenInstructions.line", { count: sites.length, sites: joinNames(sites, t) });
}
