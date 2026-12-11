import type { ServerUpdate, ServerUpdateNotice, UpdateHowTo } from "@talos/client";
import { howToUpdate, latestLabel } from "@talos/client/lib/server-outdated";
import type { DougFaceName } from "@talos/ui/motion/doug-face";

/**
 * Pure logic, localized copy, changelog section parsing, session dismissal store, and UI-thread motion math for
 * Conversas' full-bleed Vidro Lima `UpdateHero`.
 */

export interface UpdateHeroWords {
  badge: string;
  title: (version: string) => string;
  /** The card shows only while the server is behind: never words that say it already has the new one. */
  subtitleDefault: string;
  subtitlePinned: string;
  subtitleUpdating: string;
  subtitleFailed: string;
  update: string;
  updating: string;
  later: string;
  whatsNew: string;
  hideNotes: string;
  changelogTitle: (version: string) => string;
  sectionNew: string;
  sectionChanged: string;
  sectionFixed: string;
  fullChangelog: string;
  emptyNotes: string;
}

const WORDS: Record<"pt" | "en", UpdateHeroWords> = {
  pt: {
    badge: "Nova versão",
    title: (version) => (version ? `TALOS ${version} chegou` : "Nova versão do TALOS"),
    subtitleDefault: "Seu servidor ainda não está nela. Atualize para receber as novidades.",
    subtitlePinned: "Seu servidor está preso numa versão anterior e não muda sozinho.",
    subtitleUpdating: "Atualizando seu servidor agora",
    subtitleFailed: "Não foi possível atualizar agora",
    update: "Atualizar",
    updating: "Atualizando…",
    later: "Depois",
    whatsNew: "Novidades",
    hideNotes: "Ocultar",
    changelogTitle: (version) => (version ? `TALOS ${version}` : "TALOS"),
    sectionNew: "Novo",
    sectionChanged: "Alterado",
    sectionFixed: "Corrigido",
    fullChangelog: "Changelog completo",
    emptyNotes: "Veja as novidades completas no guia da versão.",
  },
  en: {
    badge: "New release",
    title: (version) => (version ? `TALOS ${version} is here` : "New TALOS release"),
    subtitleDefault: "Your server doesn't run it yet. Update to get what's new.",
    subtitlePinned: "Your server is held on an earlier version and won't change by itself.",
    subtitleUpdating: "Updating your server now",
    subtitleFailed: "Could not update right now",
    update: "Update",
    updating: "Updating…",
    later: "Later",
    whatsNew: "What's new",
    hideNotes: "Hide",
    changelogTitle: (version) => (version ? `TALOS ${version}` : "TALOS"),
    sectionNew: "New",
    sectionChanged: "Changed",
    sectionFixed: "Fixed",
    fullChangelog: "Full changelog",
    emptyNotes: "See the full release details in the update guide.",
  },
};

export function updateHeroWords(lang: string | undefined): UpdateHeroWords {
  return lang?.toLowerCase().startsWith("pt") ? WORDS.pt : WORDS.en;
}

const dismissed = new Set<string>();

export function dismissUpdateHero(key: string): void {
  if (key) dismissed.add(key);
}

export function isUpdateHeroDismissed(key: string): boolean {
  return dismissed.has(key);
}

export function resetUpdateHeroDismissed(): void {
  dismissed.clear();
}

export interface UpdateHeroModel {
  key: string;
  version: string;
  releaseDate: string | null;
  notes: readonly string[];
  canOneClick: boolean;
  state: "idle" | "requested" | "updating" | "failed";
  /** What "Atualizar" shows where no updater can do it: the command for this install and the guide. Never empty. */
  howTo: UpdateHowTo;
}

const MAX_HERO_NOTES = 24;

/** Formats an ISO release date in UTC so display stays deterministic across timezones. */
export function formatReleaseDate(iso: string | null | undefined, locale: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(locale || "pt-BR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Whether the expandable changelog drawer has notes or a release guide link to show. */
export function hasUpdateChangelog(model: Pick<UpdateHeroModel, "notes" | "howTo">): boolean {
  return model.notes.length > 0 || Boolean(model.howTo.guideUrl?.trim());
}

/**
 * Resolves the unified Update Hero model from `me.updateAvailable` (notice for owners/admins) and
 * `useServerUpdate()` (live updater state & commit list). Returns `null` when nothing is pending or the notice was
 * deferred for this session.
 */
export function resolveUpdateHero(input: {
  notice?: ServerUpdateNotice | null;
  serverUpdate?: ServerUpdate | null;
  locale: string;
  dismissedKeys?: ReadonlySet<string>;
}): UpdateHeroModel | null {
  const { notice, serverUpdate, locale, dismissedKeys = dismissed } = input;
  const liveAvailable = Boolean(
    serverUpdate &&
      (serverUpdate.available ||
        serverUpdate.state === "requested" ||
        serverUpdate.state === "updating" ||
        serverUpdate.state === "failed"),
  );
  if (!notice && !liveAvailable) return null;
  if (serverUpdate?.state === "done") return null;

  const key = notice?.latest.commit || serverUpdate?.latest || notice?.latest.version || "latest";
  if (dismissedKeys.has(key)) return null;

  const version = notice ? latestLabel(notice, locale) : serverUpdate?.latest ? serverUpdate.latest.slice(0, 7) : "";
  const releaseDate =
    notice?.latest.date && !version.includes("·") ? formatReleaseDate(notice.latest.date, locale) : null;

  const rawNotes = notice?.notes && notice.notes.length > 0 ? notice.notes : (serverUpdate?.changes ?? []);
  const notes = [...new Set(rawNotes.map((n) => n.trim()).filter(Boolean))].slice(0, MAX_HERO_NOTES);

  const state: UpdateHeroModel["state"] =
    serverUpdate?.state === "requested" || serverUpdate?.state === "updating" || serverUpdate?.state === "failed"
      ? serverUpdate.state
      : "idle";

  return {
    key,
    version,
    releaseDate,
    notes,
    canOneClick: Boolean(serverUpdate?.updater && (serverUpdate.available || state !== "idle")),
    state,
    howTo: howToUpdate(notice, serverUpdate),
  };
}

/** The line under the title: what the server is doing about the new version, as it stands. */
export function heroSubtitle(w: UpdateHeroWords, now: { updating: boolean; failed: boolean; pinned?: boolean }) {
  if (now.updating) return w.subtitleUpdating;
  if (now.failed) return w.subtitleFailed;
  return now.pinned ? w.subtitlePinned : w.subtitleDefault;
}

export interface ChangelogSection {
  key: string;
  title: string;
  items: readonly string[];
}

type CategoryKey = "new" | "changed" | "fixed";

const CATEGORY_ALIASES: Record<string, CategoryKey> = {
  novo: "new",
  novidades: "new",
  new: "new",
  added: "new",
  alterado: "changed",
  melhorias: "changed",
  changed: "changed",
  improved: "changed",
  improvements: "changed",
  corrigido: "fixed",
  correções: "fixed",
  correcoes: "fixed",
  fixed: "fixed",
  fixes: "fixed",
  bugfixes: "fixed",
};

const stripBullet = (line: string): string => line.replace(/^[-*•]\s+/, "").trim();

const capitalizeFirst = (text: string): string => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

function categoryTitle(key: CategoryKey, words: UpdateHeroWords): string {
  if (key === "changed") return words.sectionChanged;
  if (key === "fixed") return words.sectionFixed;
  return words.sectionNew;
}

function matchExplicitHeading(line: string, words: UpdateHeroWords): { key: string; title: string } | null {
  const markdown = /^#{1,3}\s+(.+?)\s*$/.exec(line);
  if (markdown) {
    const raw = (markdown[1] ?? "").replace(/:$/, "").trim();
    if (!raw) return null;
    const cat = CATEGORY_ALIASES[raw.toLowerCase()];
    return cat ? { key: cat, title: categoryTitle(cat, words) } : { key: `heading:${raw.toLowerCase()}`, title: raw };
  }
  const standalone = /^([^\s:][^:]{0,40}?)\s*:?$/.exec(line);
  if (!standalone) return null;
  const raw = (standalone[1] ?? "").trim();
  const cat = CATEGORY_ALIASES[raw.toLowerCase()];
  return cat ? { key: cat, title: categoryTitle(cat, words) } : null;
}

const CONVENTIONAL_PREFIXES: readonly [RegExp, CategoryKey][] = [
  [/^(?:fix|bugfix|hotfix)(?:\([^)]*\))?:\s+(.+)$/i, "fixed"],
  [/^(?:perf|refactor|change|changed|improve|chore|style|docs)(?:\([^)]*\))?:\s+(.+)$/i, "changed"],
  [/^(?:feat|add|new)(?:\([^)]*\))?:\s+(.+)$/i, "new"],
];

/**
 * Splits raw release notes into localized changelog sections. Explicit markdown or category headings are preserved in
 * order; plain or conventional-commit lines are grouped cleanly into Novo / Alterado / Corrigido.
 */
export function parseChangelogSections(notes: readonly string[], lang: string | undefined): ChangelogSection[] {
  const words = updateHeroWords(lang);
  const lines = notes.map((n) => n.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  const hasExplicitHeading = lines.some((line) => matchExplicitHeading(line, words) !== null);
  if (hasExplicitHeading) {
    const sections: { key: string; title: string; items: string[] }[] = [];
    let current: { key: string; title: string; items: string[] } | null = null;
    for (const line of lines) {
      const heading = matchExplicitHeading(line, words);
      if (heading) {
        current = { key: heading.key, title: heading.title, items: [] };
        sections.push(current);
        continue;
      }
      const item = stripBullet(line);
      if (!item) continue;
      if (!current) {
        current = { key: "new", title: words.sectionNew, items: [] };
        sections.push(current);
      }
      if (!current.items.includes(item)) current.items.push(item);
    }
    return sections.filter((s) => s.items.length > 0);
  }

  const buckets: Record<CategoryKey, string[]> = { new: [], changed: [], fixed: [] };
  const addToBucket = (key: CategoryKey, value: string) => {
    if (value && !buckets[key].includes(value)) buckets[key].push(value);
  };
  for (const line of lines) {
    const item = stripBullet(line);
    if (!item) continue;
    let matched = false;
    for (const [pattern, key] of CONVENTIONAL_PREFIXES) {
      const m = pattern.exec(item);
      if (m) {
        const body = (m[1] ?? "").trim();
        if (body) addToBucket(key, capitalizeFirst(body));
        matched = true;
        break;
      }
    }
    if (!matched) addToBucket("new", item);
  }

  const order: readonly CategoryKey[] = ["new", "changed", "fixed"];
  return order
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, title: categoryTitle(key, words), items: buckets[key] }));
}

const scrimAt = (alpha: number) => `rgba(10, 9, 4, ${alpha})`;
/** How far under the header's controls the dark scrim takes to leave. */
const SCRIM_TAIL = 68;

export interface HeroTopScrim {
  height: number;
  colors: readonly [string, string, string, string, string];
  locations: readonly [number, number, number, number, number];
}

/**
 * The dark theme's shade over the top of the lime hero, so the header's light words keep AA: held down to `controls`
 * (the header row's foot, from the screen's top), then eased out over `SCRIM_TAIL` in short steps. One short straight
 * fade ended in a hard olive band across the card.
 */
export function heroTopScrim(controls: number): HeroTopScrim {
  const hold = Number.isFinite(controls) && controls > 0 ? controls : 0;
  const height = hold + SCRIM_TAIL;
  const at = (share: number) => (hold + SCRIM_TAIL * share) / height;
  return {
    height,
    colors: [scrimAt(0.62), scrimAt(0.56), scrimAt(0.34), scrimAt(0.12), scrimAt(0)],
    locations: [0, at(0), at(0.35), at(0.68), 1],
  };
}

function finiteNum(v: number, fallback: number): number {
  "worklet";
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clampRange(v: number, min: number, max: number): number {
  "worklet";
  return v < min ? min : v > max ? max : v;
}

export interface HeroOverscrollFrame {
  pull: number;
  glowExtra: number;
  dougLift: number;
  happy: boolean;
  lookY: number;
  face: DougFaceName;
}

/**
 * UI-thread worklet mapping `TabScreen`'s negative pull-to-refresh `y` offset onto the `UpdateHero` card:
 * extends top lime glow cleanly with zero seam and makes Doug react happily past 26pt pull.
 */
export function heroOverscroll(y: number, reduced = false): HeroOverscrollFrame {
  "worklet";
  if (reduced || typeof y !== "number" || !Number.isFinite(y) || y >= 0) {
    return { pull: 0, glowExtra: 0, dougLift: 0, happy: false, lookY: 0, face: "idle" };
  }
  const depth = -y;
  const pull = Math.min(1, depth / 84);
  const happy = depth >= 26;
  return {
    pull,
    glowExtra: Math.min(48, depth * 0.45),
    dougLift: -Math.min(8, pull * 8),
    happy,
    lookY: -pull * 0.35,
    face: happy ? "happy" : "idle",
  };
}

/** Half-cycle duration (ms) for the giant eyes' playful left-right rocking loop. */
export const HERO_EYE_ROCK_HALF_MS = 850;

export interface HeroEyeFrame {
  rotateDeg: number;
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
}

/**
 * UI-thread worklet driving the hero's giant rocking and blinking eyes (`rock` in `-1..1`, `blink` in `0..1`, `pull` in
 * `0..1`). Produces a gentle side-to-side tilt (`±4.5°`), horizontal glance, squint blinks, and pull-to-refresh lift.
 */
export function heroEyeFrame(rock: number, blink: number, pull: number, reduced = false): HeroEyeFrame {
  "worklet";
  if (reduced) {
    return { rotateDeg: 0, translateX: 0, translateY: 0, scaleX: 1, scaleY: 1 };
  }
  const r = clampRange(finiteNum(rock, 0), -1, 1);
  const b = clampRange(finiteNum(blink, 0), 0, 1);
  const p = clampRange(finiteNum(pull, 0), 0, 1);
  const happySquint = p > 0.31 ? clampRange((p - 0.31) / 0.69, 0, 1) : 0;
  const squint = Math.max(b, happySquint * 0.62);
  const rawRotate = r * 4.5;
  const rawTx = r * 4.5;
  const rawTy = -(Math.abs(r) * 1.5 + p * 6);
  return {
    rotateDeg: rawRotate === 0 ? 0 : rawRotate,
    translateX: rawTx === 0 ? 0 : rawTx,
    translateY: rawTy === 0 ? 0 : rawTy,
    scaleX: 1 + b * 0.18 + happySquint * 0.12,
    scaleY: clampRange(1 - squint * 0.89, 0.11, 1.06),
  };
}
