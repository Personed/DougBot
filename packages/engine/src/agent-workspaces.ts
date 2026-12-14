import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, opendir, rm, rmdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const AGENT_WORKSPACE_MAX_WRITE_BYTES = 1024 * 1024;
export const AGENT_WORKSPACE_READ_BYTES = 5 * 1024 * 1024;
export const AGENT_WORKSPACE_LIST_MAX_DEPTH = 6;
export const AGENT_WORKSPACE_LIST_MAX_ENTRIES = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class AgentWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentWorkspaceError";
  }
}

export interface AgentWorkspaceLog {
  warn(message: string, context?: Record<string, unknown>): void;
}

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  isDir: boolean;
}

const codeOf = (error: unknown) => (error && typeof error === "object" && "code" in error ? String(error.code) : null);

const maybeLstat = async (path: string) => {
  try {
    return await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
};

function requireAbsolute(path: string) {
  if (!isAbsolute(path)) throw new AgentWorkspaceError("The agent workspace directory must be absolute.");
}

function requireDirectory(stat: Awaited<ReturnType<typeof lstat>>) {
  if (stat.isSymbolicLink()) throw new AgentWorkspaceError("Symlinks are not allowed in an agent workspace.");
  if (!stat.isDirectory()) throw new AgentWorkspaceError("An agent workspace path is not a directory.");
}

async function ensureDirectory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
  }
  const stat = await lstat(path);
  requireDirectory(stat);
  await chmod(path, 0o700);
}

function workspaceParts(rootDir: string, orgId: string, agentId: string) {
  requireAbsolute(rootDir);
  if (!UUID.test(orgId) || !UUID.test(agentId)) throw new AgentWorkspaceError("Workspace IDs must be UUIDs.");
  const base = resolve(rootDir);
  const orgRoot = join(base, orgId.toLowerCase());
  const agentRoot = join(orgRoot, agentId.toLowerCase());
  const relativeRoot = relative(base, agentRoot);
  if (!relativeRoot || relativeRoot === ".." || relativeRoot.startsWith(`..${sep}`) || isAbsolute(relativeRoot))
    throw new AgentWorkspaceError("The agent workspace path leaves its root.");
  return { base, orgRoot, agentRoot };
}

export function agentWorkspaceRoot(rootDir: string, orgId: string, agentId: string) {
  return workspaceParts(rootDir, orgId, agentId).agentRoot;
}

export function resolveAgentWorkspacesDir(config: { AGENT_WORKSPACES_DIR?: string; FILES_DIR?: string }): string {
  if (config.AGENT_WORKSPACES_DIR) {
    requireAbsolute(config.AGENT_WORKSPACES_DIR);
    return resolve(config.AGENT_WORKSPACES_DIR);
  }
  if (config.FILES_DIR) {
    requireAbsolute(config.FILES_DIR);
    return join(resolve(config.FILES_DIR, ".."), "workspaces");
  }
  return "/app/data/workspaces";
}

async function ensureRoot(rootDir: string, orgId: string, agentId: string) {
  const paths = workspaceParts(rootDir, orgId, agentId);
  await mkdir(paths.base, { recursive: true, mode: 0o700 });
  requireDirectory(await lstat(paths.base));
  await ensureDirectory(paths.orgRoot);
  await ensureDirectory(paths.agentRoot);
  return paths;
}

async function existingRoot(rootDir: string, orgId: string, agentId: string) {
  const paths = workspaceParts(rootDir, orgId, agentId);
  const baseStat = await maybeLstat(paths.base);
  if (!baseStat) return null;
  requireDirectory(baseStat);
  const orgStat = await maybeLstat(paths.orgRoot);
  if (!orgStat) return null;
  requireDirectory(orgStat);
  const rootStat = await maybeLstat(paths.agentRoot);
  if (!rootStat) return null;
  requireDirectory(rootStat);
  return paths;
}

function relativeParts(path: string) {
  if (typeof path !== "string" || path.includes("\0") || path.includes("\\"))
    throw new AgentWorkspaceError("Use a relative path with forward slashes.");
  if (isAbsolute(path) || /^[a-z]:/i.test(path)) throw new AgentWorkspaceError("Absolute paths are not allowed.");
  const parts = path.split("/");
  if (parts.includes("..")) throw new AgentWorkspaceError("Paths cannot contain a `..` segment.");
  return parts.filter((part) => part && part !== ".");
}

function isWithin(root: string, target: string) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function targetFor(rootDir: string, orgId: string, agentId: string, path: string, createParents: boolean) {
  const parts = relativeParts(path);
  const paths = createParents ? await ensureRoot(rootDir, orgId, agentId) : await existingRoot(rootDir, orgId, agentId);
  if (!paths) throw new AgentWorkspaceError("Workspace file not found.");
  if (parts.length === 0) return { root: paths.agentRoot, target: paths.agentRoot, stat: await lstat(paths.agentRoot) };

  let parent = paths.agentRoot;
  for (const part of parts.slice(0, -1)) {
    const next = join(parent, part);
    let stat = await maybeLstat(next);
    if (!stat && createParents) {
      await mkdir(next, { mode: 0o700 });
      await chmod(next, 0o700);
      stat = await lstat(next);
    }
    if (!stat) throw new AgentWorkspaceError("Workspace file not found.");
    requireDirectory(stat);
    parent = next;
  }

  const target = resolve(parent, parts.at(-1) as string);
  if (!isWithin(paths.agentRoot, target)) throw new AgentWorkspaceError("The path leaves the agent workspace.");
  const stat = await maybeLstat(target);
  if (stat?.isSymbolicLink()) throw new AgentWorkspaceError("Symlinks are not allowed in an agent workspace.");
  return { root: paths.agentRoot, target, stat };
}

async function workspaceBytes(root: string) {
  let total = 0;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (!dir) continue;
    const stream = await opendir(dir);
    for await (const entry of stream) {
      const child = join(dir, entry.name);
      const stat = await lstat(child);
      if (stat.isSymbolicLink()) throw new AgentWorkspaceError("Symlinks are not allowed in an agent workspace.");
      if (stat.isDirectory()) pending.push(child);
      else if (stat.isFile()) total += stat.size;
    }
  }
  return total;
}

const writeLocks = new Map<string, Promise<void>>();

async function withWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = writeLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveLock) => {
    release = resolveLock;
  });
  const queued = previous.then(() => current);
  writeLocks.set(key, queued);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (writeLocks.get(key) === queued) writeLocks.delete(key);
  }
}

export async function writeAgentWorkspaceFile(
  rootDir: string,
  orgId: string,
  agentId: string,
  path: string,
  content: string,
  quotaBytes: number,
) {
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength > AGENT_WORKSPACE_MAX_WRITE_BYTES)
    throw new AgentWorkspaceError("A workspace write may be at most 1 MiB.");
  if (!Number.isSafeInteger(quotaBytes) || quotaBytes < 1)
    throw new AgentWorkspaceError("The workspace quota must be a positive number of bytes.");
  const parts = relativeParts(path);
  if (parts.length === 0) throw new AgentWorkspaceError("A workspace file path is required.");
  const root = agentWorkspaceRoot(rootDir, orgId, agentId);
  return withWriteLock(root, async () => {
    const { target, stat } = await targetFor(rootDir, orgId, agentId, path, true);
    if (stat?.isDirectory()) throw new AgentWorkspaceError("A workspace file path cannot be a directory.");
    if (stat && !stat.isFile()) throw new AgentWorkspaceError("Only regular workspace files can be written.");
    const usedBefore = await workspaceBytes(root);
    const usedBytes = usedBefore - (stat?.size ?? 0) + bytes.byteLength;
    if (usedBytes > quotaBytes) throw new AgentWorkspaceError("The agent workspace quota would be exceeded.");
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
    const file = await open(target, flags, 0o600);
    try {
      await file.chmod(0o600);
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    return { size: bytes.byteLength, usedBytes, quotaBytes };
  });
}

function decodeUtf8(bytes: Uint8Array, allowCutTail: boolean): string | null {
  if (bytes.includes(0)) return null;
  for (let cut = 0; cut <= (allowCutTail ? 3 : 0); cut++) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytes.byteLength - cut));
    } catch {
      // A read capped in the middle of a multibyte character may drop only that final character.
    }
  }
  return null;
}

function cutText(text: string, max: number) {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

export async function readAgentWorkspaceFile(
  rootDir: string,
  orgId: string,
  agentId: string,
  path: string,
  options: { maxBytes?: number; maxChars?: number } = {},
) {
  const maxBytes = options.maxBytes ?? AGENT_WORKSPACE_READ_BYTES;
  const maxChars = options.maxChars ?? 40_000;
  const { target, stat } = await targetFor(rootDir, orgId, agentId, path, false);
  if (!stat) throw new AgentWorkspaceError("Workspace file not found.");
  if (!stat.isFile()) throw new AgentWorkspaceError("Only regular workspace files can be read.");
  const byteLength = Math.min(stat.size, maxBytes);
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let bytes: Buffer;
  try {
    bytes = Buffer.alloc(byteLength);
    let offset = 0;
    while (offset < byteLength) {
      const { bytesRead } = await file.read(bytes, offset, byteLength - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    bytes = bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
  const text = decodeUtf8(bytes, stat.size > byteLength);
  if (text === null) throw new AgentWorkspaceError(`Binary file (${stat.size} bytes) is not shown as text.`);
  const truncated = stat.size > byteLength || text.length > maxChars;
  return { text: cutText(text, maxChars), size: stat.size, truncated };
}

async function directoryHasEntries(path: string) {
  const stream = await opendir(path);
  try {
    return Boolean(await stream.read());
  } finally {
    await stream.close();
  }
}

export async function listAgentWorkspaceFiles(
  rootDir: string,
  orgId: string,
  agentId: string,
  options: { maxDepth?: number; maxEntries?: number } = {},
) {
  const maxDepth = options.maxDepth ?? AGENT_WORKSPACE_LIST_MAX_DEPTH;
  const maxEntries = options.maxEntries ?? AGENT_WORKSPACE_LIST_MAX_ENTRIES;
  const { agentRoot } = await ensureRoot(rootDir, orgId, agentId);
  const entries: WorkspaceFileEntry[] = [];
  let truncated = false;

  async function visit(directory: string, prefix: string, depth: number): Promise<void> {
    const stream = await opendir(directory);
    for await (const entry of stream) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      const child = join(directory, entry.name);
      const stat = await lstat(child);
      if (stat.isSymbolicLink()) throw new AgentWorkspaceError("Symlinks are not allowed in an agent workspace.");
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const isDir = stat.isDirectory();
      entries.push({ path, size: isDir ? 0 : stat.size, isDir });
      if (isDir) {
        if (depth >= maxDepth) {
          if (await directoryHasEntries(child)) truncated = true;
        } else {
          await visit(child, path, depth + 1);
        }
      }
      if (truncated) return;
    }
  }

  await visit(agentRoot, "", 1);
  return { entries, truncated };
}

export async function deleteAgentWorkspaceFile(rootDir: string, orgId: string, agentId: string, path: string) {
  const parts = relativeParts(path);
  if (parts.length === 0) throw new AgentWorkspaceError("The workspace root cannot be deleted.");
  const { target, stat } = await targetFor(rootDir, orgId, agentId, path, false);
  if (!stat) throw new AgentWorkspaceError("Workspace file not found.");
  if (stat.isDirectory()) await rmdir(target);
  else await rm(target);
}

async function removeWorkspacePath(rootDir: string, orgId: string, agentId?: string) {
  const paths = agentId
    ? workspaceParts(rootDir, orgId, agentId)
    : (() => {
        requireAbsolute(rootDir);
        if (!UUID.test(orgId)) throw new AgentWorkspaceError("Workspace IDs must be UUIDs.");
        const base = resolve(rootDir);
        const orgRoot = join(base, orgId.toLowerCase());
        return { base, orgRoot, agentRoot: orgRoot };
      })();
  const baseStat = await maybeLstat(paths.base);
  if (!baseStat) return;
  requireDirectory(baseStat);
  const parent = agentId ? paths.orgRoot : paths.base;
  const parentStat = await maybeLstat(parent);
  if (!parentStat) return;
  if (parentStat.isSymbolicLink()) throw new AgentWorkspaceError("Symlinks are not allowed in an agent workspace.");
  if (!parentStat.isDirectory()) throw new AgentWorkspaceError("An agent workspace path is not a directory.");
  const target = agentId ? paths.agentRoot : paths.orgRoot;
  const stat = await maybeLstat(target);
  if (!stat) return;
  await rm(target, { recursive: true, force: true });
}

function warnCleanup(log: AgentWorkspaceLog | undefined, message: string, context: Record<string, unknown>) {
  try {
    log?.warn(message, context);
  } catch {
    // Cleanup must not change the deletion outcome.
  }
}

export async function removeAgentWorkspace(
  rootDir: string | undefined,
  orgId: string,
  agentId: string,
  log?: AgentWorkspaceLog,
) {
  if (!rootDir) return;
  try {
    await removeWorkspacePath(rootDir, orgId, agentId);
  } catch (error) {
    warnCleanup(log, "agent workspace cleanup failed", { orgId, agentId, error: String(error) });
  }
}

export async function removeOrganizationWorkspaces(
  rootDir: string | undefined,
  orgId: string,
  log?: AgentWorkspaceLog,
) {
  if (!rootDir) return;
  try {
    await removeWorkspacePath(rootDir, orgId);
  } catch (error) {
    warnCleanup(log, "organization workspaces cleanup failed", { orgId, error: String(error) });
  }
}
