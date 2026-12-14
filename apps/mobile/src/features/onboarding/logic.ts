import type { DougTeamTemplate, DougTemplateMember, TeamTemplate, WorkspaceMode } from "@talos/client";
import { knownErrorText } from "@talos/client/lib/errors";
import { platformZoneName } from "@talos/client/lib/routines";
import { webmailOf } from "@talos/client/lib/text";
import type { TFunction } from "i18next";

/**
 * The phone's first run: what the workspace is for (ADR 0159), then, for a company or team, its company on one screen
 * and its team (docs/adr/doug-0042-onboarding-curto.md); then its DM (ADR 0137). Pure: no React Native imports.
 */

/** The two answers to "What will you use TALOS for?" (ADR 0159), in this order. */
export const PURPOSES = ["personal", "team"] as const satisfies readonly WorkspaceMode[];

/**
 * The workspace an answer makes, or what one made here already is set to when a later step failed: "For me" is a
 * personal workspace named in the person's language (renamed in Settings like any other), with no name to ask; a
 * company or team is the name typed. The mode goes along either way (a server that doesn't know it ignores it).
 */
export const workspaceAnswer = (t: TFunction, purpose: WorkspaceMode, name: string) =>
  purpose === "personal"
    ? { name: t("onboarding.personal.name"), mode: "personal" as const }
    : { name: name.trim(), mode: "team" as const };

/** A save that failed: what the server's code says (a refused workspace, a restriction), else that it didn't save. */
export const stepFailedText = (t: TFunction, error: unknown, locale?: string) =>
  knownErrorText(t, error, locale) ?? t("mobile.onb.failed");

/** The phone's time zone ("America/Sao_Paulo"), or null. */
export function phoneTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** "America/Sao_Paulo" → "Sao Paulo": the city, readable. */
export function zoneCity(zone: string): string {
  const city = zone.split("/").pop() ?? zone;
  return city.replace(/_/g, " ");
}

/**
 * The time zone as people read it, in their language ("Horário Padrão de Brasília"); its city ("Sao Paulo", from the
 * id, without accents) where the platform has no name for it, or only an offset ("GMT-03:00").
 */
export function zoneLabel(zone: string, locale: string): string {
  return platformZoneName(zone, locale) ?? zoneCity(zone);
}

/** Personal mailboxes beyond the big webmails (`webmailOf`): their domain names a provider, never a company. */
const PERSONAL_DOMAINS = new Set([
  "uol.com.br",
  "bol.com.br",
  "terra.com.br",
  "ig.com.br",
  "globo.com",
  "globomail.com",
  "r7.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "yandex.com",
  "mail.com",
  "zoho.com",
  "tutanota.com",
  "hey.com",
  "fastmail.com",
]);

/**
 * A workspace name from a work address, for the first run's field: `ana@acme.com.br` → "Acme",
 * `bruno@loja-sol.com` → "Loja Sol". Null for a personal mailbox (Gmail, Outlook, UOL…) or no usable domain, so
 * the field starts empty there.
 */
export function orgNameFromEmail(email: string): string | null {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  if (!domain.includes(".") || webmailOf(email) || PERSONAL_DOMAINS.has(domain)) return null;
  const labels = domain.split(".").filter((l) => l && l !== "www" && l !== "mail");
  const first = labels[0];
  if (!first || first.length < 2) return null;
  return first
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toLocaleUpperCase() + w.slice(1))
    .join(" ");
}

/** The Doug team's template id (docs/adr/doug-0030-time-doug.md): its card, apart from the gallery. */
export const DOUG_TEMPLATE = "doug";

/**
 * The Doug template as the call with Doug answers it, when the server has one; an older server (no `doug`, or one with
 * no members) has none and the old step shows.
 */
export const dougOf = (
  doug: DougTeamTemplate | null | undefined,
): (TeamTemplate & { members: DougTemplateMember[] }) | null =>
  doug?.members && doug.members.length > 0 ? { ...doug, members: doug.members } : null;

/**
 * The ready-made models ("Outro modelo pronto"): the gallery as it comes, which never holds the Doug team. A server
 * older than `?with=doug` may still list it, so it is dropped when it is there.
 */
export const otherTemplates = (templates: readonly TeamTemplate[]) => templates.filter((x) => x.id !== DOUG_TEMPLATE);

/**
 * The members the Doug team template lists as people to check: the right hand is fixed, the rest (the manager's
 * HQ under it) can be unchecked one by one. `top` are the rows of the list, `under` each one's reports.
 */
export function memberTree(members: readonly DougTemplateMember[]) {
  const handles = new Set(members.map((m) => m.handle));
  const under = new Map<string, DougTemplateMember[]>();
  const top: DougTemplateMember[] = [];
  for (const m of members) {
    if (m.reportsTo && handles.has(m.reportsTo)) under.set(m.reportsTo, [...(under.get(m.reportsTo) ?? []), m]);
    else top.push(m);
  }
  return { top, under };
}

/** The handles the person keeps: every member but the ones unchecked, the right hand always. */
export const keptHandles = (members: readonly DougTemplateMember[], unchecked: ReadonlySet<string>): string[] =>
  members.filter((m) => m.rightHand || !unchecked.has(m.handle)).map((m) => m.handle);

/** The agents the team adds beyond the right hand, which already exists: what "quem entra" counts. */
export const newMembers = (members: readonly DougTemplateMember[], kept: readonly string[]) =>
  members.filter((m) => !m.rightHand && kept.includes(m.handle));

/** The right hand in the template, whose check never comes off; null only in a template that names none. */
export const rightHandMember = (members: readonly DougTemplateMember[]): DougTemplateMember | null =>
  members.find((m) => m.rightHand) ?? null;

/**
 * "Quem entra" says how many agents the team adds: the right hand already exists, so it isn't counted and is named
 * apart ("15 agentes novos + o DOUG"); a template that names no right hand counts alone.
 */
export const countText = (t: TFunction, adding: number, rightHand: string | null) =>
  rightHand
    ? t("mobile.dougOnb.countNew", { count: adding, name: rightHand })
    : t("mobile.dougOnb.count", { count: adding });

/** Its role, when it says something its name doesn't ("Copywriter" as both says nothing twice). */
export const roleLine = (m: Pick<DougTemplateMember, "name" | "role">): string | null =>
  m.role.trim().toLocaleLowerCase() === m.name.trim().toLocaleLowerCase() ? null : m.role;

/** An agent besides the right hand is needed: with only the Doug, the team would still be empty. */
export const hasAgents = (members: readonly DougTemplateMember[], kept: readonly string[]) =>
  members.some((m) => !m.rightHand && kept.includes(m.handle));

/** The kept agents that work on a computer, for the notice and its button. */
export const computerMembers = (members: readonly DougTemplateMember[], kept: readonly string[]) =>
  members.filter((m) => m.needsComputer && kept.includes(m.handle));

/** A set with `handle` taken in or out. */
export function toggled(set: ReadonlySet<string>, handle: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(handle)) next.add(handle);
  return next;
}

/** One card of the first run's ready-made teams (docs/adr/doug-0042-onboarding-curto.md, addendum 2026-11-26). */
export interface FirstRunChoice {
  id: string;
  name: string;
  sub: string;
  agents: { name: string; handle: string }[];
  recommended: boolean;
  /** Kept in code, shown as such: the Doug team that should make it is away on this server. */
  basic?: boolean;
}

/**
 * The ready-made teams, as the web's first run lists them: the Doug team whole first (a company's), then the gallery's
 * (a business's, or a personal workspace's own); the one for this business leads, marked "Recomendado", else the Doug
 * team. Pure, so the order is unit-tested.
 */
export function firstRunChoices(
  doug: { name: string; sub: string; members: { name: string; handle: string; rightHand?: boolean }[] } | null,
  gallery: readonly {
    id: string;
    name: string;
    sub: string;
    team: { agents: { name: string; handle: string }[] };
    basic?: boolean;
  }[],
  business: string | null,
): FirstRunChoice[] {
  const fromGallery = gallery
    .filter((x) => x.id !== DOUG_TEMPLATE)
    .map((x) => ({
      id: x.id,
      name: x.name,
      sub: x.sub,
      agents: x.team.agents.map((a) => ({ name: a.name, handle: a.handle })),
      // A stand-in is nobody's recommendation.
      recommended: !x.basic && business !== null && x.id === business,
      ...(x.basic ? { basic: true } : {}),
    }));
  const whole =
    doug && doug.members.length > 0
      ? [
          {
            id: DOUG_TEMPLATE,
            name: doug.name,
            sub: doug.sub,
            agents: doug.members.filter((m) => !m.rightHand).map((m) => ({ name: m.name, handle: m.handle })),
            recommended: !fromGallery.some((c) => c.recommended),
          },
        ]
      : [];
  const all = [...whole, ...fromGallery];
  return [...all.filter((c) => c.recommended), ...all.filter((c) => !c.recommended)];
}

/** The first run's screens, in order (the web's), from where the rail stands. */
export type FirstRunScreen = "type" | "company" | "template" | "plan" | "ai" | "people" | "open";

export const firstRunScreen = (
  at: "name" | "team" | "plan" | "ai" | "people" | "open",
  created: boolean,
  pro: boolean,
): FirstRunScreen => (at === "name" ? (!created && !pro ? "type" : "company") : at === "team" ? "template" : at);

/** Emails typed for the people step: split on commas, spaces and lines, trimmed, lowercased, each once. */
export const typedEmails = (text: string) => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)),
  ),
];
