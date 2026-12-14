import { afterEach, expect, test } from "bun:test";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import { deleteAgent } from "../src/agent-deletion";
import { agentWorkspaceRoot, writeAgentWorkspaceFile } from "../src/agent-workspaces";
import { purgeWorkspace, scheduleDeletion } from "../src/workspace-deletion";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
let workspaceDir: string | undefined;

afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
  f = undefined;
  if (workspaceDir) await rm(workspaceDir, { recursive: true, force: true });
  workspaceDir = undefined;
});

async function prepareWorkspace() {
  const fixture = await setup();
  f = fixture;
  const rootDir = await mkdtemp(join(tmpdir(), "talos-agent-workspace-cleanup-"));
  workspaceDir = rootDir;
  await writeAgentWorkspaceFile(rootDir, fixture.org.id, fixture.agent.id, "notes.txt", "private", 1024);
  return { fixture, rootDir, path: agentWorkspaceRoot(rootDir, fixture.org.id, fixture.agent.id) };
}

test("agent deletion removes that agent's workspace", async () => {
  const { fixture, rootDir, path } = await prepareWorkspace();
  await deleteAgent(
    {
      db: fixture.db,
      pubsub: fixture.pubsub,
      ...(fixture.machineHub ? { hub: fixture.machineHub } : {}),
      agentWorkspacesDir: rootDir,
    },
    fixture.owner.id,
    fixture.org.id,
    fixture.agent.id,
  );
  await expect(access(path)).rejects.toThrow();
});

test("workspace purge removes its agent workspaces", async () => {
  const { fixture, rootDir, path } = await prepareWorkspace();
  await scheduleDeletion({ db: fixture.db, pubsub: fixture.pubsub }, fixture.owner.id, fixture.org.id, "owner");
  await fixture.db
    .update(schema.organizations)
    .set({ deletionDueAt: new Date(Date.now() - 60_000) })
    .where(eq(schema.organizations.id, fixture.org.id));

  expect(await purgeWorkspace({ db: fixture.db, agentWorkspacesDir: rootDir }, fixture.org.id)).toBe(true);
  await expect(access(path)).rejects.toThrow();
  await expect(access(join(rootDir, fixture.org.id))).rejects.toThrow();
});
