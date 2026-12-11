import { afterEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { COMPUTER_SKILL_BYTES } from "@talos/adapters/machine-protocol";
import { RunnerError } from "../../runner/errors";
import { findSkillFolders, readSkillFolder } from "../../runner/skill-folders";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const SKILL_MD = "---\nname: notes\ndescription: Take notes the way the team likes.\n---\n\nWrite short notes.\n";

/** A home with Claude Code's, Codex's and the shared folder's skills, as installers leave them. */
function home() {
  const root = tempDir("skill-folders-");
  dirs.push(root);
  const notes = path.join(root, ".claude/skills/notes");
  mkdirSync(path.join(notes, "scripts"), { recursive: true });
  mkdirSync(path.join(notes, ".git"), { recursive: true });
  mkdirSync(path.join(notes, "node_modules/x"), { recursive: true });
  writeFileSync(path.join(notes, "SKILL.md"), SKILL_MD);
  writeFileSync(path.join(notes, "scripts/run.sh"), "echo hi\n");
  writeFileSync(path.join(notes, ".git/HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(notes, "node_modules/x/index.js"), "module.exports = 1\n");
  // A link inside a skill is never followed: it could lead anywhere on the computer.
  writeFileSync(path.join(root, "secret.txt"), "not for the server\n");
  symlinkSync(path.join(root, "secret.txt"), path.join(notes, "secret.txt"));
  // A skill folder that is itself a link (installers link one into several CLIs).
  const shared = path.join(root, "elsewhere/review");
  mkdirSync(shared, { recursive: true });
  writeFileSync(path.join(shared, "SKILL.md"), SKILL_MD.replace("notes", "review"));
  mkdirSync(path.join(root, ".agents/skills"), { recursive: true });
  symlinkSync(shared, path.join(root, ".agents/skills/review"));
  // A folder with no SKILL.md, and a hidden one.
  mkdirSync(path.join(root, ".codex/skills/empty"), { recursive: true });
  mkdirSync(path.join(root, ".codex/skills/.system"), { recursive: true });
  return root;
}

test("lists each skill folder of the CLIs with the head of its SKILL.md", async () => {
  const root = home();
  const { skills, truncated } = await findSkillFolders(root);
  expect(truncated).toBeUndefined();
  expect(skills.map((s) => [s.folder, s.cli])).toEqual([
    [".claude/skills/notes", "claude"],
    [".codex/skills/empty", "codex"],
    [".agents/skills/review", "agents"],
  ]);
  expect(skills[0]?.head).toBe(SKILL_MD);
  expect(skills[0]?.files).toBe(2);
  expect(skills[1]?.head).toBeNull();
  expect(skills[2]?.head).toContain("name: review");
});

test("a home with none of the folders lists nothing", async () => {
  const root = tempDir("skill-folders-");
  dirs.push(root);
  expect(await findSkillFolders(root)).toEqual({ skills: [] });
});

test("reads one folder whole, leaving out links, history and packages", async () => {
  const root = home();
  const { files } = await readSkillFolder(".claude/skills/notes", root);
  expect(files.map((f) => f.path)).toEqual(["SKILL.md", "scripts/run.sh"]);
  expect(Buffer.from(files[0]?.base64 ?? "", "base64").toString()).toBe(SKILL_MD);
  expect((await readSkillFolder(".agents/skills/review", root)).files.map((f) => f.path)).toEqual(["SKILL.md"]);
});

test("refuses anything but a skill folder under the roots", async () => {
  const root = home();
  for (const folder of [
    "..",
    ".claude/skills/../..",
    ".claude/skills",
    ".ssh/x",
    ".claude/skills/a/b",
    ".claude/skills/.x",
  ]) {
    await expect(readSkillFolder(folder, root)).rejects.toThrow(RunnerError);
  }
  await expect(readSkillFolder(".claude/skills/missing", root)).rejects.toMatchObject({ code: "not_found" });
});

test("a folder past the limit is refused before it is read", async () => {
  const root = home();
  writeFileSync(path.join(root, ".claude/skills/notes/big.bin"), Buffer.alloc(COMPUTER_SKILL_BYTES + 1));
  await expect(readSkillFolder(".claude/skills/notes", root)).rejects.toMatchObject({ code: "too_large" });
});
