import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  COMPUTER_SKILL_BYTES,
  COMPUTER_SKILL_HEAD_BYTES,
  COMPUTER_SKILL_ROOTS,
  COMPUTER_SKILLS_MAX,
  type ComputerSkillFolder,
  isComputerSkillFolder,
  type MachineReplies,
} from "@talos/adapters/machine-protocol";
import { RunnerError } from "./errors";

/**
 * The skills this computer's own Claude Code and Codex already have, brought into the workspace by the person who
 * connected it (docs/adr/doug-0153-skills-from-the-computer.md). Read only: one folder per skill straight under each of
 * `COMPUTER_SKILL_ROOTS` in the runner's home. A skill folder may be a link (installers link one folder into several
 * CLIs); inside it nothing that is a link is read, and nothing past `COMPUTER_SKILL_BYTES` leaves the computer.
 */

/** Folders a skill carries that are never the skill: a checkout's history, installed packages, caches. */
const LEFT_OUT = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", ".DS_Store", ".pytest_cache"]);
/** At most this many files read from one skill folder (`SKILL_LIMITS.maxFiles` on the server). */
const MAX_FILES = 3000;

/** The start of a file, at most `bytes` of it. */
async function headOf(file: string, bytes: number): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(file, "r");
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** The files of a skill folder, its path inside it and size: no link followed, `LEFT_OUT` skipped. */
async function filesIn(dir: string, limit = MAX_FILES): Promise<{ path: string; size: number }[]> {
  const found: { path: string; size: number }[] = [];
  const walk = async (rel: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (found.length >= limit) return;
      if (LEFT_OUT.has(e.name)) continue;
      const inside = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(inside);
      else if (e.isFile()) {
        const size = await lstat(path.join(dir, inside)).then(
          (s) => s.size,
          () => -1,
        );
        if (size >= 0) found.push({ path: inside, size });
      }
    }
  };
  await walk("");
  return found;
}

/** A skill folder's own place: the folder itself, or where its link leads. Null when it isn't a folder. */
async function folderAt(home: string, folder: string): Promise<string | null> {
  const at = path.join(home, folder);
  try {
    const real = await realpath(at);
    return (await stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** `skills.find`: every skill folder under the roots, with the head of its `SKILL.md`. */
export async function findSkillFolders(home: string = os.homedir()): Promise<MachineReplies["skills.find"]> {
  const skills: ComputerSkillFolder[] = [];
  let truncated = false;
  for (const { root, cli } of COMPUTER_SKILL_ROOTS) {
    let names: string[];
    try {
      names = (await readdir(path.join(home, root))).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const folder = `${root}/${name}`;
      if (!isComputerSkillFolder(folder)) continue;
      const real = await folderAt(home, folder);
      if (!real) continue;
      if (skills.length >= COMPUTER_SKILLS_MAX) {
        truncated = true;
        break;
      }
      const files = await filesIn(real);
      skills.push({
        folder,
        cli,
        head: await headOf(path.join(real, "SKILL.md"), COMPUTER_SKILL_HEAD_BYTES),
        files: files.length,
        bytes: files.reduce((sum, f) => sum + f.size, 0),
      });
    }
  }
  return truncated ? { skills, truncated } : { skills };
}

/** `skills.read`: one skill folder whole, refused past `COMPUTER_SKILL_BYTES` or `MAX_FILES`. */
export async function readSkillFolder(
  folder: string,
  home: string = os.homedir(),
): Promise<MachineReplies["skills.read"]> {
  if (!isComputerSkillFolder(folder)) throw new RunnerError("bad_request", "Not a skill folder");
  const real = await folderAt(home, folder);
  if (!real) throw new RunnerError("not_found", `${folder} isn't on this computer`);
  const listed = await filesIn(real, MAX_FILES + 1);
  if (listed.length > MAX_FILES) {
    throw new RunnerError("too_large", `${folder} has more than ${MAX_FILES} files`);
  }
  const total = listed.reduce((sum, f) => sum + f.size, 0);
  if (total > COMPUTER_SKILL_BYTES) {
    throw new RunnerError("too_large", `${folder} has ${total} bytes, more than ${COMPUTER_SKILL_BYTES}`);
  }
  const files: MachineReplies["skills.read"]["files"] = [];
  let read = 0;
  for (const f of listed) {
    const data = await readFile(path.join(real, f.path)).catch(() => null);
    if (!data) continue;
    read += data.length;
    // Grown while being read: refused as if it had been that size.
    if (read > COMPUTER_SKILL_BYTES)
      throw new RunnerError("too_large", `${folder} grew past ${COMPUTER_SKILL_BYTES} bytes`);
    files.push({ path: f.path, base64: data.toString("base64") });
  }
  return { files };
}
