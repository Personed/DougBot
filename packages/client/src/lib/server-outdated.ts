import { appDocsUrl } from "@talos/i18n/docs";
import type { ServerUpdate, ServerUpdateNotice, UpdateHowTo } from "../api/types";

/**
 * The outdated server's notice (docs/adr/doug-0071-outdated-server-notice.md), the same in every app: shown to who
 * owns or configures a workspace while `GET /me` says a newer server is out. Hidden, it stays hidden only until the
 * app loads again, and only for that newer version: it comes back until the server is updated.
 */

/** A version as people read it: its name when it has one, else the commit's first 7 characters. */
export function versionLabel(v: { version: string | null; commit: string | null }): string | null {
  return v.version ?? (v.commit ? v.commit.slice(0, 7) : null);
}

/** The newest server's label, with its date when it says one (`2026.11.27.1`, `a1b2c3d · 27 Nov 2026`). */
export function latestLabel(notice: ServerUpdateNotice, locale: string): string {
  const name = versionLabel(notice.latest) ?? notice.latest.commit.slice(0, 7);
  if (notice.latest.version || !notice.latest.date) return name;
  const date = new Date(notice.latest.date);
  if (Number.isNaN(date.getTime())) return name;
  return `${name} · ${date.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** What hides the notice of one newer version until the app loads again. */
export function hiddenKey(notice: ServerUpdateNotice) {
  return `doug.serverOutdated.hidden.${notice.latest.commit}`;
}

/** The words over the command as plain text, for a phone's system alert, which draws no code (the web draws it). */
export const plainRunWords = (words: string) => words.replaceAll("`", "");

/** A docker-compose install updated as TALOS's guide says: for a server too old to say how itself. */
export const COMPOSE_HOW_TO: UpdateHowTo = {
  command: "docker compose pull && docker compose up -d",
  guideUrl: appDocsUrl("install-on-a-server", "upgrades"),
};

/**
 * How to update this server by hand: as the daily notice says it, else as the answer about the published image does
 * (that one reaches the app first), else the guide's: the app is often newer than the server it asks.
 */
export function howToUpdate(
  notice: ServerUpdateNotice | null | undefined,
  update: ServerUpdate | null | undefined,
): UpdateHowTo {
  return notice?.howTo ?? update?.howTo ?? COMPOSE_HOW_TO;
}

type HowToKey =
  | "serverOutdated.dialogTitle"
  | "serverOutdated.run"
  | "serverOutdated.runPinned"
  | "serverOutdated.kept";

/** "Como atualizar" as a phone's system alert: the web dialog's words, command and guide. */
export function howToAlert(t: (key: HowToKey) => string, howTo: UpdateHowTo) {
  const run = plainRunWords(t(howTo.pinned ? "serverOutdated.runPinned" : "serverOutdated.run"));
  return {
    title: t("serverOutdated.dialogTitle"),
    message: [run, howTo.command, t("serverOutdated.kept")].join("\n\n"),
    guideUrl: howTo.guideUrl || null,
  };
}
