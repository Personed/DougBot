import { afterEach, expect, test } from "bun:test";
import { COMPUTER_SKILLS_PROTOCOL } from "@talos/adapters";
import { schema } from "@talos/db";
import {
  computerSkills,
  ForbiddenError,
  importComputerSkills,
  MachineOfflineError,
  type MachineSkillsDeps,
  saveSkill,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const md = (name: string, description = "Take notes the way the team likes.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nWrite short notes.\n`;
const b64 = (text: string) => Buffer.from(text).toString("base64");

/** What the person's computer holds: its skill folders and their files. */
const FOLDERS: Record<string, { head: string | null; files: Record<string, string> }> = {
  ".claude/skills/notes": { head: md("notes"), files: { "SKILL.md": md("notes"), "scripts/run.sh": "echo hi\n" } },
  ".agents/skills/notes": { head: md("notes"), files: { "SKILL.md": md("notes") } },
  ".codex/skills/review": { head: md("review", "Review a pull request."), files: { "SKILL.md": md("review") } },
  ".codex/skills/broken": { head: "no frontmatter here", files: { "SKILL.md": "no frontmatter here" } },
};

/** A hub where every computer is on and answers from `FOLDERS`; `calls`: what was asked. */
function deps(online = true): MachineSkillsDeps & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    db: f.db,
    blobs: f.artifactDeps.blobs,
    calls,
    hub: {
      status: async () => (online ? ({ online: true } as never) : null),
      call: (async (_id: string, req: { op: string; folder?: string }) => {
        calls.push(req);
        if (req.op === "skills.find") {
          return {
            skills: Object.entries(FOLDERS).map(([folder, v]) => ({
              folder,
              cli: folder.split("/")[0]?.slice(1),
              head: v.head,
              files: Object.keys(v.files).length,
              bytes: 100,
            })),
          };
        }
        const folder = FOLDERS[req.folder ?? ""];
        return { files: Object.entries(folder?.files ?? {}).map(([path, text]) => ({ path, base64: b64(text) })) };
      }) as never,
    },
  };
}

async function computer(userId: string, over: Partial<typeof schema.machines.$inferInsert> = {}) {
  const [m] = await f.db
    .insert(schema.machines)
    .values({
      orgId: f.org.id,
      name: "Mac da Ana",
      kind: "connected",
      pairedByUserId: userId,
      protocol: COMPUTER_SKILLS_PROTOCOL,
      ...over,
    })
    .returning();
  if (!m) throw new Error("no machine");
  return m;
}

test("lists the skills of the person's own computer, once each, with what can't be installed", async () => {
  f = await setup();
  const mac = await computer(f.owner.id);
  await saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
    name: "review",
    description: "Older review.",
    body: "Old.",
    metadata: {},
    source: "manual",
  });
  const { computers } = await computerSkills(deps(), f.owner.id, f.org.id);
  expect(computers).toHaveLength(1);
  expect(computers[0]?.id).toBe(mac.id);
  expect(computers[0]?.state).toBe("ready");
  const skills = computers[0]?.skills ?? [];
  // `notes` linked into two CLIs' folders is listed once.
  expect(skills.map((s) => [s.folder, s.name, s.replaces ?? null, s.problem?.code ?? null])).toEqual([
    [".claude/skills/notes", "notes", null, null],
    [".codex/skills/review", "review", "installed", null],
    [".codex/skills/broken", "broken", null, "skill.no_frontmatter"],
  ]);
});

test("someone else's computer, an old app or one that is off is never read", async () => {
  f = await setup();
  const ana = f.owner.id;
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await computer(bia.id, { name: "PC da Bia" });
  await computer(ana, { name: "Mac velho", protocol: COMPUTER_SKILLS_PROTOCOL - 1 });
  await computer(ana, { name: "Servidor", executors: { mode: "system" } as never });
  const d = deps();
  expect((await computerSkills(d, ana, f.org.id)).computers.map((c) => [c.name, c.state])).toEqual([
    ["Mac velho", "outdated"],
    ["Servidor", "system"],
  ]);
  expect(d.calls).toEqual([]);
  await computer(ana, { name: "Notebook" });
  const off = await computerSkills(deps(false), ana, f.org.id);
  expect(off.computers.find((c) => c.name === "Notebook")?.state).toBe("offline");
});

test("installs the folders picked, files and all, as the team's or the person's own", async () => {
  f = await setup();
  const mac = await computer(f.owner.id);
  const d = deps();
  const installed = await importComputerSkills(d, f.owner.id, f.org.id, mac.id, [
    ".claude/skills/notes",
    ".codex/skills/review",
  ]);
  expect(installed.map((s) => [s.name, s.source, s.ownerUserId ?? null])).toEqual([
    ["notes", "upload", null],
    ["review", "upload", null],
  ]);
  expect(installed[0]?.files.map((x) => x.path)).toContain("scripts/run.sh");
  expect(d.calls).toEqual([
    { op: "skills.read", folder: ".claude/skills/notes" },
    { op: "skills.read", folder: ".codex/skills/review" },
  ]);
  const mine = await importComputerSkills(d, f.owner.id, f.org.id, mac.id, [".codex/skills/review"], {
    personal: true,
  });
  expect(mine[0]?.ownerUserId).toBe(f.owner.id);
});

test("only the person who connected it, while it is on, and only skill folders", async () => {
  f = await setup();
  const mac = await computer(f.owner.id);
  const admin = await addMember(f.db, f.org.id, "admin", "rui");
  await expect(
    importComputerSkills(deps(), admin.id, f.org.id, mac.id, [".claude/skills/notes"]),
  ).rejects.toBeInstanceOf(ForbiddenError);
  await expect(
    importComputerSkills(deps(false), f.owner.id, f.org.id, mac.id, [".claude/skills/notes"]),
  ).rejects.toBeInstanceOf(MachineOfflineError);
  await expect(importComputerSkills(deps(), f.owner.id, f.org.id, mac.id, [".ssh/id_rsa"])).rejects.toBeInstanceOf(
    ValidationError,
  );
  // Nothing saved when one of the picks can't be installed.
  await expect(
    importComputerSkills(deps(), f.owner.id, f.org.id, mac.id, [".claude/skills/notes", ".codex/skills/broken"]),
  ).rejects.toMatchObject({ code: "skill.no_frontmatter" });
  const saved = await f.db.select().from(schema.skills);
  expect(saved.filter((s) => s.name === "notes")).toEqual([]);
});
