import type { Dirent } from "node:fs";
import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createRoute, z } from "@hono/zod-openapi";
import { sandboxPaths } from "@talos/adapters";
import { NotFoundError, ValidationError } from "@talos/engine/errors";
import type { MachineCaller } from "@talos/engine/machine-hub";
import { createMachineSandboxProvider } from "@talos/engine/machine-provider";
import { listAgentTasks } from "@talos/engine/machine-tasks";
import { viewerScope } from "@talos/engine/right-hand-seats";
import { requireComputerManager } from "@talos/engine/sandbox";
import { agentWorkspace, normalizeRequestPath } from "../../../runner/paths";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agent workspace"];
const AgentParams = OrgParams.extend({ agentId: z.uuid() });
const File = z.object({ path: z.string(), isDir: z.boolean(), size: z.number() });
const Workspace = z
  .object({
    state: z.enum(["no_computer", "sleeping", "offline", "online"]),
    machine: z
      .object({
        id: z.uuid(),
        name: z.string(),
        online: z.boolean(),
        standby: z.boolean(),
        lastSeenAt: z.string().nullable(),
      })
      .nullable(),
    files: z.array(File),
    latestScreenshot: z.string().nullable(),
    terminal: z.array(
      z.object({
        id: z.uuid(),
        title: z.string(),
        executor: z.string(),
        status: z.string(),
        command: z.string(),
        lines: z.array(z.string()),
        exitCode: z.number().nullable(),
        startedAt: z.string().nullable(),
        endedAt: z.string().nullable(),
      }),
    ),
    filesError: z.string().nullable(),
  })
  .openapi("AgentWorkspace");
const FileView = z
  .object({
    path: z.string(),
    size: z.number(),
    contentType: z.string(),
    encoding: z.enum(["utf8", "base64"]),
    content: z.string(),
    truncated: z.boolean(),
  })
  .openapi("AgentWorkspaceFile");

const MAX_LIST_ENTRIES = 200;
const READ_BYTES = 768 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const hidden = (rel: string) => rel.split("/").some((part) => part.startsWith("."));
const imageType = (file: string) => IMAGE_TYPES[path.extname(file).toLowerCase()] ?? null;
const imageFile = (file: { path: string; isDir: boolean }) => !file.isDir && imageType(file.path) !== null;

async function listDiskFiles(root: string, depth = 3) {
  const entries: { path: string; isDir: boolean; size: number }[] = [];
  const walk = async (abs: string, rel: string, level: number) => {
    let items: Dirent[];
    try {
      items = await readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (entries.length >= MAX_LIST_ENTRIES) return;
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (hidden(childRel)) continue;
      const childAbs = path.join(abs, item.name);
      let isDir = item.isDirectory();
      let size = 0;
      let descend = isDir;
      try {
        if (item.isSymbolicLink()) {
          const real = await realpath(childAbs);
          if (!(real === root || real.startsWith(`${root}${path.sep}`))) continue;
          if (hidden(path.relative(root, real).split(path.sep).join("/"))) continue;
          const s = await stat(real);
          isDir = s.isDirectory();
          size = isDir ? 0 : s.size;
          descend = false;
        } else if (!isDir) {
          size = (await lstat(childAbs)).size;
        }
      } catch {
        continue;
      }
      entries.push({ path: childRel, isDir, size });
      if (descend && level < depth) await walk(childAbs, childRel, level + 1);
    }
  };
  try {
    if ((await stat(root)).isDirectory()) await walk(root, "", 1);
  } catch {
    // No workspace yet: an empty folder, not an error.
  }
  return entries;
}

async function diskWorkspace(deps: AppDeps, orgId: string, scope: { id: string; handle: string; name?: string }) {
  if (deps.config.MACHINE_PROVISIONING !== "server") return null;
  const root = sandboxPaths(deps.config.SERVER_SANDBOX_DIR, orgId).workspace;
  try {
    const workspaceReal = await realpath(root);
    return await agentWorkspace(workspaceReal, scope);
  } catch {
    return null;
  }
}

async function safeDiskFile(root: string, requested: string) {
  const rel = normalizeRequestPath(requested);
  if (!rel) throw new ValidationError("Pass a file path");
  const abs = path.resolve(root, rel);
  if (!(abs === root || abs.startsWith(`${root}${path.sep}`))) throw new ValidationError("Path leaves the workspace");
  const real = await realpath(abs).catch(() => null);
  if (!real || !(real === root || real.startsWith(`${root}${path.sep}`))) throw new NotFoundError("File not found");
  return { rel, real };
}

/** The agent workspace's files and latest machine work for its Tela tab. Reading files needs the computer's manager. */
export function workspaceRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  const resolve = async (orgId: string, agentId: string, userId: string) => {
    await requireComputerManager(deps.db, userId, orgId, agentId);
    const hub = deps.extras?.sandbox?.machines?.hub;
    if (!hub) throw new ValidationError("Connected computers are not available on this server");
    const resolved = await viewerScope(deps.db, orgId, agentId, userId, undefined, true);
    if (!resolved) throw new NotFoundError("Agent not found");
    if ("reason" in resolved) throw new ValidationError(resolved.message);
    if (!resolved.machineId || !resolved.scope) return { machine: null, scope: null, status: null, hub };
    const status = await hub.status(resolved.machineId).catch(() => null);
    return { machine: resolved.machineId, scope: resolved.scope, status, hub };
  };

  const filesOf = async (
    orgId: string,
    machineId: string,
    scope: { id: string; handle: string; name?: string },
    status: Awaited<ReturnType<MachineCaller["status"]>>,
    hub: MachineCaller,
  ) => {
    const disk = await diskWorkspace(deps, orgId, scope);
    if (disk && status?.kind !== "connected") {
      return { files: await listDiskFiles(disk), error: null };
    }
    if (!status?.online) return { files: [], error: null };
    try {
      const provider = createMachineSandboxProvider(hub, scope);
      const files = (await provider.listFiles(machineId, "", 3)).filter((file) => !hidden(file.path));
      return { files: files.slice(0, MAX_LIST_ENTRIES), error: null };
    } catch {
      return { files: [], error: "unreachable" };
    }
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/workspace",
      tags,
      security,
      summary: "Files and latest terminal work of an agent's computer workspace (owner or admins)",
      request: { params: AgentParams },
      responses: { 200: json(Workspace), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const resolved = await resolve(orgId, agentId, c.get("user").id);
      const standby = resolved.status?.standby === true;
      const state = (
        !resolved.machine
          ? "no_computer"
          : standby && !resolved.status?.online
            ? "sleeping"
            : resolved.status?.online
              ? "online"
              : "offline"
      ) as "no_computer" | "sleeping" | "offline" | "online";
      const files =
        resolved.machine && resolved.scope && resolved.status
          ? await filesOf(orgId, resolved.machine, resolved.scope, resolved.status, resolved.hub)
          : { files: [], error: null };
      const images = files.files
        .filter(imageFile)
        .map((file) => file.path)
        .sort()
        .reverse();
      const tasks = await listAgentTasks(
        deps.db,
        orgId,
        agentId,
        5,
        resolved.scope && resolved.scope.id !== agentId ? resolved.scope.id : null,
      );
      return c.json(
        {
          state,
          machine:
            resolved.machine && resolved.status
              ? {
                  id: resolved.machine,
                  name: resolved.status.name,
                  online: resolved.status.online,
                  standby,
                  lastSeenAt: resolved.status.lastSeenAt ?? null,
                }
              : null,
          files: files.files,
          latestScreenshot: images.find((file) => file.startsWith("screenshots/")) ?? images[0] ?? null,
          terminal: tasks.map((task) => ({
            id: task.id,
            title: task.title,
            executor: task.executor,
            status: task.status,
            command: task.command,
            lines: Array.isArray(task.recentLines) ? task.recentLines.slice(-10) : [],
            exitCode: task.exitCode,
            startedAt: task.startedAt?.toISOString() ?? null,
            endedAt: task.endedAt?.toISOString() ?? null,
          })),
          filesError: files.error,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/workspace/file",
      tags,
      security,
      summary: "Read one text or image file from an agent's computer workspace (owner or admins)",
      request: { params: AgentParams, query: z.object({ path: z.string().min(1).max(1000) }) },
      responses: { 200: json(FileView), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const requested = c.req.valid("query").path;
      const resolved = await resolve(orgId, agentId, c.get("user").id);
      if (!resolved.machine || !resolved.scope || !resolved.status) throw new NotFoundError("Workspace not found");
      let bytes: Uint8Array | null = null;
      let size = 0;
      let rel = requested;
      const disk = await diskWorkspace(deps, orgId, resolved.scope);
      if (disk && resolved.status.kind !== "connected") {
        const file = await safeDiskFile(disk, requested);
        rel = file.rel;
        size = (await stat(file.real)).size;
        if (size <= READ_BYTES) {
          bytes = await readFile(file.real);
        } else {
          const handle = await open(file.real, "r");
          try {
            const part = Buffer.alloc(READ_BYTES);
            const { bytesRead } = await handle.read(part, 0, READ_BYTES, 0);
            bytes = part.subarray(0, bytesRead);
          } finally {
            await handle.close();
          }
        }
      } else {
        if (!resolved.status.online) throw new ValidationError("The computer is asleep or offline");
        rel = normalizeRequestPath(requested);
        const provider = createMachineSandboxProvider(resolved.hub, resolved.scope);
        bytes = await provider.readFile(resolved.machine, rel);
        size = bytes?.byteLength ?? 0;
      }
      if (!bytes) throw new NotFoundError("File not found");
      const truncated = size > READ_BYTES;
      const part = bytes.subarray(0, READ_BYTES);
      const type = imageType(rel) ?? "text/plain";
      const image = imageType(rel) !== null;
      const text = !image && !part.includes(0) ? Buffer.from(part).toString("utf8") : null;
      return c.json(
        {
          path: rel,
          size,
          contentType: text !== null ? "text/plain" : type,
          encoding: (text !== null ? "utf8" : "base64") as "utf8" | "base64",
          content: text !== null ? text : Buffer.from(part).toString("base64"),
          truncated,
        },
        200,
      );
    },
  );

  return app;
}
