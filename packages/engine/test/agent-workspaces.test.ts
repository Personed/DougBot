import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import { createAgentWorkspaceToolSource } from "../src/agent-workspace-tools";
import {
  agentWorkspaceRoot,
  deleteAgentWorkspaceFile,
  listAgentWorkspaceFiles,
  readAgentWorkspaceFile,
  removeAgentWorkspace,
  resolveAgentWorkspacesDir,
  writeAgentWorkspaceFile,
} from "../src/agent-workspaces";
import type { ToolContext } from "../src/tools/types";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

const roots: string[] = [];
let f: Fixture | undefined;

afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
  f = undefined;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function workspace() {
  const rootDir = await mkdtemp(join(tmpdir(), "talos-agent-workspaces-"));
  roots.push(rootDir);
  return { rootDir, orgId: randomUUID(), agentId: randomUUID() };
}

describe("agent workspaces", () => {
  test("resolves alongside the configured files folder and defaults to the container data folder", () => {
    expect(resolveAgentWorkspacesDir({})).toBe("/app/data/workspaces");
    expect(resolveAgentWorkspacesDir({ FILES_DIR: "/app/data/files" })).toBe("/app/data/workspaces");
    expect(resolveAgentWorkspacesDir({ AGENT_WORKSPACES_DIR: "/srv/private/workspaces" })).toBe(
      "/srv/private/workspaces",
    );
    expect(() => resolveAgentWorkspacesDir({ AGENT_WORKSPACES_DIR: "relative/workspaces" })).toThrow(/absolute/);
  });

  test("validates UUIDs, creates private roots, and rejects traversal and absolute paths", async () => {
    const { rootDir, orgId, agentId } = await workspace();
    await expect(writeAgentWorkspaceFile(rootDir, "not-an-org", agentId, "a.txt", "text", 1024)).rejects.toThrow(
      /UUIDs/,
    );
    const file = await writeAgentWorkspaceFile(rootDir, orgId, agentId, "notes/hello.txt", "hello", 1024);
    expect(file).toEqual({ size: 5, usedBytes: 5, quotaBytes: 1024 });
    const root = agentWorkspaceRoot(rootDir, orgId, agentId);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    expect((await stat(join(root, "notes", "hello.txt"))).mode & 0o777).toBe(0o600);
    expect((await listAgentWorkspaceFiles(rootDir, orgId, agentId)).entries).toEqual([
      { path: "notes", size: 0, isDir: true },
      { path: "notes/hello.txt", size: 5, isDir: false },
    ]);
    for (const path of ["../x", "/etc/passwd", "a/../../b", "a\\..\\b", "bad\0path"]) {
      await expect(writeAgentWorkspaceFile(rootDir, orgId, agentId, path, "x", 1024)).rejects.toThrow();
    }
  });

  test("tenant B cannot read, overwrite, list or delete tenant A files", async () => {
    const a = await workspace();
    const b = await workspace();
    await writeAgentWorkspaceFile(a.rootDir, a.orgId, a.agentId, "notes/secret.txt", "tenant-a-secret", 1024);

    await expect(readAgentWorkspaceFile(a.rootDir, b.orgId, b.agentId, "notes/secret.txt")).rejects.toThrow(
      /not found/i,
    );
    expect(await listAgentWorkspaceFiles(a.rootDir, b.orgId, b.agentId)).toEqual({ entries: [], truncated: false });
    await writeAgentWorkspaceFile(a.rootDir, b.orgId, b.agentId, "notes/secret.txt", "tenant-b-file", 1024);
    expect(await readAgentWorkspaceFile(a.rootDir, a.orgId, a.agentId, "notes/secret.txt")).toMatchObject({
      text: "tenant-a-secret",
    });
    await deleteAgentWorkspaceFile(a.rootDir, b.orgId, b.agentId, "notes/secret.txt");
    expect(await readAgentWorkspaceFile(a.rootDir, a.orgId, a.agentId, "notes/secret.txt")).toMatchObject({
      text: "tenant-a-secret",
    });
    expect(agentWorkspaceRoot(a.rootDir, a.orgId, a.agentId)).not.toBe(
      agentWorkspaceRoot(a.rootDir, b.orgId, b.agentId),
    );
  });

  test("rejects symlinks in paths and listings without following them", async () => {
    const { rootDir, orgId, agentId } = await workspace();
    await writeAgentWorkspaceFile(rootDir, orgId, agentId, "safe.txt", "inside", 1024);
    const root = agentWorkspaceRoot(rootDir, orgId, agentId);
    const outside = join(rootDir, "outside.txt");
    await writeFile(outside, "outside");
    await symlink(outside, join(root, "link.txt"));

    await expect(readAgentWorkspaceFile(rootDir, orgId, agentId, "link.txt")).rejects.toThrow(/Symlinks/);
    await expect(writeAgentWorkspaceFile(rootDir, orgId, agentId, "link.txt", "overwrite", 1024)).rejects.toThrow(
      /Symlinks/,
    );
    await expect(listAgentWorkspaceFiles(rootDir, orgId, agentId)).rejects.toThrow(/Symlinks/);
    expect(await readFile(outside, "utf8")).toBe("outside");
  });

  test("enforces a per-agent quota, replacement accounting, and a one-MiB write cap", async () => {
    const { rootDir, orgId, agentId } = await workspace();
    expect(await writeAgentWorkspaceFile(rootDir, orgId, agentId, "same.txt", "é", 4)).toEqual({
      size: 2,
      usedBytes: 2,
      quotaBytes: 4,
    });
    expect(await writeAgentWorkspaceFile(rootDir, orgId, agentId, "same.txt", "abcd", 4)).toEqual({
      size: 4,
      usedBytes: 4,
      quotaBytes: 4,
    });
    await expect(writeAgentWorkspaceFile(rootDir, orgId, agentId, "more.txt", "x", 4)).rejects.toThrow(/quota/);
    await expect(
      writeAgentWorkspaceFile(rootDir, orgId, agentId, "too-large.txt", "x".repeat(1024 * 1024 + 1), 2_000_000),
    ).rejects.toThrow(/1 MiB/);
  });

  test("caps text reads and refuses binary files with their byte size", async () => {
    const { rootDir, orgId, agentId } = await workspace();
    await writeAgentWorkspaceFile(rootDir, orgId, agentId, "large.txt", "x".repeat(100_000), 200_000);
    const read = await readAgentWorkspaceFile(rootDir, orgId, agentId, "large.txt", { maxChars: 120 });
    expect(read).toEqual({ text: "x".repeat(120), size: 100_000, truncated: true });
    const root = agentWorkspaceRoot(rootDir, orgId, agentId);
    await writeFile(join(root, "binary.bin"), Buffer.from([0, 1, 2, 3]));
    await expect(readAgentWorkspaceFile(rootDir, orgId, agentId, "binary.bin")).rejects.toThrow(/4 bytes/);
  });

  test("lists no more than 500 entries or depth six", async () => {
    const first = await workspace();
    await listAgentWorkspaceFiles(first.rootDir, first.orgId, first.agentId);
    const firstRoot = agentWorkspaceRoot(first.rootDir, first.orgId, first.agentId);
    for (let i = 0; i < 501; i++) await writeFile(join(firstRoot, `file-${String(i).padStart(3, "0")}`), "");
    const capped = await listAgentWorkspaceFiles(first.rootDir, first.orgId, first.agentId);
    expect(capped.entries).toHaveLength(500);
    expect(capped.truncated).toBe(true);

    const second = await workspace();
    await listAgentWorkspaceFiles(second.rootDir, second.orgId, second.agentId);
    const secondRoot = agentWorkspaceRoot(second.rootDir, second.orgId, second.agentId);
    const deep = join(secondRoot, "a", "b", "c", "d", "e", "f", "g");
    await mkdir(deep, { recursive: true });
    await writeFile(join(deep, "leaf.txt"), "");
    const depthLimited = await listAgentWorkspaceFiles(second.rootDir, second.orgId, second.agentId);
    expect(depthLimited.entries.every((entry) => entry.path.split("/").length <= 6)).toBe(true);
    expect(depthLimited.truncated).toBe(true);
  });

  test("refuses root deletion but deletes files and empty directories", async () => {
    const { rootDir, orgId, agentId } = await workspace();
    await expect(deleteAgentWorkspaceFile(rootDir, orgId, agentId, "")).rejects.toThrow(/root cannot be deleted/);
    await writeAgentWorkspaceFile(rootDir, orgId, agentId, "empty/.marker", "", 1024);
    await deleteAgentWorkspaceFile(rootDir, orgId, agentId, "empty/.marker");
    await deleteAgentWorkspaceFile(rootDir, orgId, agentId, "empty");
    await expect(access(join(agentWorkspaceRoot(rootDir, orgId, agentId), "empty"))).rejects.toThrow();
  });

  test("logs cleanup failures without throwing", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "talos-agent-workspace-bad-root-"));
    roots.push(rootDir);
    const notDirectory = join(rootDir, "file");
    await writeFile(notDirectory, "not a directory");
    const warnings: string[] = [];
    await expect(
      removeAgentWorkspace(notDirectory, randomUUID(), randomUUID(), {
        warn: (message) => warnings.push(message),
      }),
    ).resolves.toBeUndefined();
    expect(warnings).toEqual(["agent workspace cleanup failed"]);
  });

  test("offers the tools only while the agent has no computer and rechecks before a call", async () => {
    f = await setup();
    const { rootDir } = await workspace();
    const source = createAgentWorkspaceToolSource({ rootDir, maxMb: 1 });
    const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id } as ToolContext;
    const tools = await source.tools(ctx);
    expect(tools.map((tool) => tool.name)).toEqual(["file_write", "file_read", "file_list", "file_delete"]);
    expect(tools.every((tool) => tool.scope === "")).toBe(true);

    const computer = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id);
    await f.db.update(schema.agents).set({ machineId: computer.machineId }).where(eq(schema.agents.id, f.agent.id));
    expect(await source.tools(ctx)).toEqual([]);
    expect(await tools[0]?.execute({ path: "nope", content: "x" }, ctx)).toMatchObject({ isError: true });

    const strictSource = createAgentWorkspaceToolSource({ rootDir, maxMb: 1, strictHosted: true });
    const strictTools = await strictSource.tools(ctx);
    expect(strictTools.map((tool) => tool.name)).toEqual(["file_write", "file_read", "file_list", "file_delete"]);
    expect(await strictTools[0]?.execute({ path: "strict/note.txt", content: "tenant-jailed" }, ctx)).toMatchObject({
      content: expect.stringContaining("Saved strict/note.txt"),
    });
    expect(await readAgentWorkspaceFile(rootDir, f.org.id, f.agent.id, "strict/note.txt")).toMatchObject({
      text: "tenant-jailed",
    });
  });
});
