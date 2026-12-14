import {
  COMPUTER_SKILL_BYTES,
  COMPUTER_SKILL_ROOTS,
  COMPUTER_SKILLS_PROTOCOL,
  type ComputerSkillCli,
  isComputerSkillFolder,
} from "@talos/adapters";
import { and, eq, inArray, isNull, ne, schema } from "@talos/db";
import { type ErrorParams, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { type MachineCaller, MachineRequestError } from "./machine-hub";
import { getMachine, MachineOfflineError, type MachineRow } from "./machines";
import { requirePermission } from "./organizations";
import {
  parseSkillMarkdown,
  type SkillDeps,
  type SkillDetail,
  saveSkill,
  skillOfFolderFiles,
  skillsOf,
} from "./skills";

/**
 * Skills brought from a person's own computer (docs/adr/doug-0153-skills-from-the-computer.md): the skill folders its
 * Claude Code and Codex already read (`COMPUTER_SKILL_ROOTS`), listed and installed in one step from Instalar skill.
 * Only the person who connected the computer: the folders are that person's own.
 */

export type MachineSkillsDeps = SkillDeps & { hub: Pick<MachineCaller, "call" | "status"> };

/** Why a skill of the computer can't be installed: a refusal's code, English text and params. */
export interface ComputerSkillProblem {
  code: string;
  message: string;
  params?: ErrorParams;
}

/**
 * A skill folder of the computer. `replaces`: a skill of this name is installed (it becomes a new version of it) or
 * was removed. `problem`: it can't be installed, and why.
 */
export interface ComputerSkill {
  folder: string;
  cli: ComputerSkillCli;
  name: string;
  description: string;
  replaces?: "installed" | "removed";
  problem?: ComputerSkillProblem;
}

/**
 * One of the person's computers and its skills. `state`: `ready` (listed), `offline`, `outdated` (its app predates
 * `COMPUTER_SKILLS_PROTOCOL`), `system` (system mode: no person's home to read).
 */
export interface SkillComputer {
  id: string;
  name: string;
  os: string;
  state: "ready" | "offline" | "outdated" | "system";
  skills: ComputerSkill[];
  truncated?: boolean;
}

/** At most this many folders installed in one go. */
export const COMPUTER_SKILLS_PICK_MAX = 50;

const problemOf = (err: ValidationError): ComputerSkillProblem => ({
  code: err.code,
  message: err.message,
  ...(err.params ? { params: err.params } : {}),
});

const tooLarge = () =>
  new ValidationError(
    `This skill's folder has more than ${COMPUTER_SKILL_BYTES / 1024 / 1024} MB. Send it as a .zip or a GitHub link.`,
    "skill.computer_too_large",
    { maxMb: COMPUTER_SKILL_BYTES / 1024 / 1024 },
  );

const isSystem = (m: MachineRow) => m.executors?.mode === "system";

/** The name and description a `SKILL.md`'s head says, or why it can't be installed. */
function aboutHead(head: string | null): { name: string; description: string } | ComputerSkillProblem {
  if (head === null) {
    return { code: "skill.no_skill_md", message: "This folder has no SKILL.md" };
  }
  try {
    const { name, description } = parseSkillMarkdown(head);
    return { name, description };
  } catch (err) {
    if (err instanceof ValidationError) return problemOf(err);
    throw err;
  }
}

/** The fields of a `skills.find` entry, checked: they come from the person's computer. */
function foldersOf(reply: unknown) {
  const list = (reply as { skills?: unknown })?.skills;
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw) => {
    const f = raw as Record<string, unknown>;
    if (!isComputerSkillFolder(f?.folder)) return [];
    const cli = COMPUTER_SKILL_ROOTS.find((r) => r.cli === f.cli)?.cli;
    if (!cli) return [];
    return [
      {
        folder: f.folder as string,
        cli,
        head: typeof f.head === "string" ? f.head : null,
        bytes: typeof f.bytes === "number" ? f.bytes : 0,
      },
    ];
  });
}

/**
 * `GET …/computer-skills`: the person's own computers in the workspace and the skills each one's CLIs have, read now
 * from those that are on. `personal`: compared with the person's personal skills, else with the team's.
 */
export async function computerSkills(
  deps: MachineSkillsDeps,
  actorId: string,
  orgId: string,
  options: { personal?: boolean } = {},
): Promise<{ computers: SkillComputer[] }> {
  await requirePermission(deps.db, actorId, orgId, "read");
  const owner = options.personal ? actorId : null;
  const mine = await deps.db
    .select()
    .from(schema.machines)
    .where(
      and(
        eq(schema.machines.orgId, orgId),
        eq(schema.machines.pairedByUserId, actorId),
        ne(schema.machines.kind, "managed"),
        isNull(schema.machines.deletedAt),
      ),
    );
  const computers = await Promise.all(
    mine.map(async (m): Promise<SkillComputer> => {
      const base = { id: m.id, name: m.name, os: m.os, skills: [] };
      if (isSystem(m)) return { ...base, state: "system" };
      if (m.protocol < COMPUTER_SKILLS_PROTOCOL) return { ...base, state: "outdated" };
      if (!(await deps.hub.status(m.id))?.online) return { ...base, state: "offline" };
      let reply: unknown;
      try {
        reply = await deps.hub.call(m.id, { op: "skills.find" });
      } catch (err) {
        if (err instanceof MachineRequestError && err.code === "unsupported") return { ...base, state: "system" };
        if (err instanceof MachineRequestError || err instanceof MachineOfflineError) {
          return { ...base, state: "offline" };
        }
        throw err;
      }
      const seen = new Set<string>();
      const skills: ComputerSkill[] = [];
      for (const f of foldersOf(reply)) {
        const about = aboutHead(f.head);
        const fallback = f.folder.slice(f.folder.lastIndexOf("/") + 1);
        if ("code" in about) {
          skills.push({ folder: f.folder, cli: f.cli, name: fallback, description: "", problem: about });
          continue;
        }
        // One skill linked into several CLIs' folders (installers do so) is listed once.
        if (seen.has(about.name)) continue;
        seen.add(about.name);
        skills.push({
          folder: f.folder,
          cli: f.cli,
          ...about,
          ...(f.bytes > COMPUTER_SKILL_BYTES ? { problem: problemOf(tooLarge()) } : {}),
        });
      }
      const names = skills.filter((s) => !s.problem).map((s) => s.name);
      if (names.length > 0) {
        const same = await deps.db
          .select({ slug: schema.skills.slug, deletedAt: schema.skills.deletedAt })
          .from(schema.skills)
          .where(and(eq(schema.skills.orgId, orgId), skillsOf(owner), inArray(schema.skills.slug, names)));
        for (const s of skills) {
          const hit = same.find((k) => k.slug === s.name);
          if (hit && !s.problem) s.replaces = hit.deletedAt ? "removed" : "installed";
        }
      }
      const truncated = (reply as { truncated?: unknown })?.truncated === true;
      return { ...base, state: "ready", skills, ...(truncated ? { truncated } : {}) };
    }),
  );
  computers.sort((a, b) => a.name.localeCompare(b.name));
  return { computers };
}

/** The computer the person may bring skills from: theirs, on, and new enough. */
async function ownComputer(deps: MachineSkillsDeps, actorId: string, orgId: string, machineId: string) {
  const machine = await getMachine(deps.db, orgId, machineId);
  if (!machine || machine.kind === "managed") throw new NotFoundError("Computer not found", "machine.not_found");
  if (machine.pairedByUserId !== actorId) {
    throw new ForbiddenError("Only the person who connected this computer can bring its skills", "machine.not_owner", {
      ownerId: machine.pairedByUserId ?? null,
    });
  }
  if (isSystem(machine)) {
    throw new ValidationError("A computer in system mode has no person's skills to bring", "machine.skills_system");
  }
  if (machine.protocol < COMPUTER_SKILLS_PROTOCOL) {
    throw new ValidationError(
      "This computer's app is too old to bring its skills. Update the app on it.",
      "machine.skills_outdated",
      { name: machine.name },
    );
  }
  if (!(await deps.hub.status(machine.id))?.online) throw new MachineOfflineError(machine.name, machine.kind);
  return machine;
}

/** One skill folder read from the computer, ready to save; a refusal names the folder. */
async function readFolder(deps: MachineSkillsDeps, machineId: string, folder: string) {
  let reply: unknown;
  try {
    reply = await deps.hub.call(machineId, { op: "skills.read", folder });
  } catch (err) {
    if (err instanceof MachineRequestError && err.code === "too_large") throw tooLarge();
    if (err instanceof MachineRequestError && err.code === "not_found") {
      throw new ValidationError(`${folder} is no longer on this computer`, "skill.computer_gone", { folder });
    }
    throw err;
  }
  const list = (reply as { files?: unknown })?.files;
  if (!Array.isArray(list)) throw new ValidationError(`${folder}: the computer sent no files`, "skill.computer_empty");
  const files = list.flatMap((raw) => {
    const f = raw as Record<string, unknown>;
    if (typeof f?.path !== "string" || typeof f.base64 !== "string") return [];
    return [{ path: f.path, data: new Uint8Array(Buffer.from(f.base64, "base64")) }];
  });
  try {
    return await skillOfFolderFiles(files);
  } catch (err) {
    if (err instanceof ValidationError) throw new ValidationError(`${folder}: ${err.message}`, err.code, err.params);
    throw err;
  }
}

/**
 * `POST …/computer-skills`: installs the skill folders picked on one of the person's computers (`folders`, as
 * `computerSkills` listed them). Every one is read and checked before any is saved. `personal`: the person's own.
 */
export async function importComputerSkills(
  deps: MachineSkillsDeps,
  actorId: string,
  orgId: string,
  machineId: string,
  folders: string[],
  options: { personal?: boolean } = {},
): Promise<SkillDetail[]> {
  await requirePermission(deps.db, actorId, orgId, options.personal ? "read" : "manage_agents");
  const picked = [...new Set(folders)];
  if (picked.length === 0) throw new ValidationError("Pick at least one skill", "skill.pick_missing");
  if (picked.length > COMPUTER_SKILLS_PICK_MAX) {
    throw new ValidationError(`Pick up to ${COMPUTER_SKILLS_PICK_MAX} skills at a time`, "skill.pick_too_many", {
      max: COMPUTER_SKILLS_PICK_MAX,
    });
  }
  const bad = picked.find((f) => !isComputerSkillFolder(f));
  if (bad) throw new ValidationError(`${bad} is not a skill folder`, "skill.computer_folder");
  const machine = await ownComputer(deps, actorId, orgId, machineId);
  const read = [];
  for (const folder of picked) read.push(await readFolder(deps, machine.id, folder));
  const names = read.map((s) => s.name);
  const twin = names.find((name, i) => names.indexOf(name) !== i);
  if (twin) throw new ValidationError(`Two of the skills picked are named ${twin}. Pick one of them.`);
  const installed: SkillDetail[] = [];
  for (const skill of read) {
    installed.push(
      await saveSkill(deps, actorId, orgId, { ...skill, source: "upload", owner: options.personal ? actorId : null }),
    );
  }
  return installed;
}
