import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * What a new version brings, for the card an open tab shows when the server it talks to was updated (Cloud or a
 * self-hosted server's updater). The notes are the commits' subjects, written for people in this repository: the
 * build reads them from `release-log.txt` at the repository's root (written by CI and `deploy/deploy.sh` before the
 * image is built, since the image's context has no `.git`), else from git itself, else there are none and the tab
 * says only that a new version is out.
 */

/** How many commits the build keeps: a tab many versions behind sees the newest of them and their count. */
export const RELEASE_NOTES_MAX = 300;

/** The log's file and the command that writes it (CI and `deploy/deploy.sh` run the same one). */
export const RELEASE_LOG = "release-log.txt";
export const RELEASE_LOG_ARGS = ["log", `-n${RELEASE_NOTES_MAX}`, "--no-merges", "--format=%H %s"];

export interface ReleaseNote {
  /** The commit, its first 8 characters. */
  sha: string;
  text: string;
}

export interface ReleaseInfo {
  /** The commit this build was made from, its first 8 characters. */
  commit: string;
  /** Newest first. */
  notes: ReleaseNote[];
}

/** Commits that say nothing to a person using the app: tests, CI, merges and fix-ups. */
const BACKSTAGE =
  /^(merge\b|revert\b|fixup!|squash!|wip\b|ci\b|ci:|chore\b|chore:|tests?\b|teste?s?\b|lint\b|format\b)/i;

/** The log's lines (`<sha> <subject>`, newest first) as the build's release info, or null when there is none. */
export function releaseInfoOf(log: string): ReleaseInfo | null {
  const lines = log
    .split("\n")
    .map((line) => /^([0-9a-f]{7,40}) (.+)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null);
  const head = lines[0];
  if (!head) return null;
  const notes = lines
    .filter((m) => !BACKSTAGE.test(m[2] ?? ""))
    .map((m) => ({ sha: (m[1] ?? "").slice(0, 8), text: (m[2] ?? "").trim() }))
    .slice(0, RELEASE_NOTES_MAX);
  return { commit: (head[1] ?? "").slice(0, 8), notes };
}

function readLog(root: string): string | null {
  const file = `${root}/${RELEASE_LOG}`;
  if (existsSync(file)) return readFileSync(file, "utf8");
  try {
    return execFileSync("git", RELEASE_LOG_ARGS, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** Where the built page says which commit it runs: the tab's own, against the server's `release.json`. */
export const COMMIT_META = "talos-commit";

/** The build writes `release.json` beside index.html and names its commit in a `<meta>` of index.html. */
export function releaseNotes(root = fileURLToPath(new URL("../..", import.meta.url))): Plugin {
  let info: ReleaseInfo | null = null;
  return {
    name: "talos:release-notes",
    apply: "build",
    buildStart() {
      const log = readLog(root);
      info = log ? releaseInfoOf(log) : null;
    },
    transformIndexHtml(html) {
      if (!info) return html;
      return html.replace("</head>", `  <meta name="${COMMIT_META}" content="${info.commit}" />\n  </head>`);
    },
    generateBundle() {
      if (!info) return;
      this.emitFile({ type: "asset", fileName: "release.json", source: JSON.stringify(info) });
    },
  };
}
