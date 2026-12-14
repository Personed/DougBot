import { Buffer } from "node:buffer";
import type { ComputerChannel, ExecRequest, ExecResult, SandboxFile, SandboxProvider } from "./sandbox";
import { SANDBOX_LIMITS } from "./sandbox";

/**
 * Wire shapes follow E2B's JS SDK: sandbox/index.ts and envd/streamingTransport.ts, connectionConfig.ts,
 * envd/process/{process_connect,process_pb}.ts, and sandbox/filesystem/index.ts plus
 * envd/filesystem/{filesystem_connect,filesystem_pb}.ts.
 * https://github.com/e2b-dev/E2B/tree/main/packages/js-sdk/src
 */
const API_URL = "https://api.e2b.app";
const ENVD_PORT = 49983;
const MAX_ENVELOPE_BYTES = 256 * 1024;
const MAX_CREATE_RESPONSE_BYTES = 16 * 1024;
const PROCESS_PATH = "/process.Process/Start";
const FILES_PATH = "/files";
const LIST_DIR_PATH = "/filesystem.Filesystem/ListDir";
const UNAVAILABLE = "This operation is not available in the ephemeral environment.";
const SUPPORTED_DOMAINS = new Set([
  "e2b.app",
  "e2b.dev",
  "e2b.pro",
  "e2b-staging.dev",
  "e2b-tango.dev",
  "e2b-juliett.dev",
  "foxtrot-2.e2b.dev",
]);

export interface EphemeralSandboxes {
  open(input: { orgId: string; agentId: string; signal?: AbortSignal }): Promise<EphemeralSandbox>;
}

export type EphemeralSandbox = SandboxProvider & {
  readonly sandboxId: string;
  close(): Promise<void>;
};

type SandboxCreated = {
  sandboxID: string;
  envdAccessToken: string;
  domain: string;
};

type E2bOptions = {
  apiKey: string;
  template: string;
  timeoutSeconds: number;
  fetch?: E2bFetch;
};

type JsonObject = Record<string, unknown>;
type E2bFetch = (input: string | Request | URL, init?: RequestInit) => Promise<Response>;

export function encodeConnectEnvelope(value: unknown): Uint8Array {
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const envelope = new Uint8Array(5 + payload.byteLength);
  envelope[0] = 0;
  new DataView(envelope.buffer).setUint32(1, payload.byteLength, false);
  envelope.set(payload, 5);
  return envelope;
}

export function decodeConnectEnvelope(envelope: Uint8Array): { flags: number; payload: unknown } {
  if (envelope.byteLength < 5) throw new Error("Invalid E2B Connect envelope.");
  const size = new DataView(envelope.buffer, envelope.byteOffset + 1, 4).getUint32(0, false);
  if (size > MAX_ENVELOPE_BYTES || envelope.byteLength !== size + 5) throw new Error("Invalid E2B Connect envelope.");
  return {
    flags: envelope[0] ?? 0,
    payload: size ? parseJson(envelope.subarray(5)) : null,
  };
}

export function createE2bSandboxes(options: E2bOptions): EphemeralSandboxes {
  const { apiKey, template, timeoutSeconds } = options;
  const http: E2bFetch = options.fetch ?? fetch;
  if (!apiKey) throw new Error("E2B_API_KEY is required.");
  if (!template) throw new Error("E2B_TEMPLATE is required.");
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 900)
    throw new Error("E2B_SANDBOX_TIMEOUT_SECONDS must be between 30 and 900.");

  return {
    async open(input) {
      const response = await safeFetch(
        http,
        `${API_URL}/v2/sandboxes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
          body: JSON.stringify({ templateID: template, timeout: timeoutSeconds }),
          ...(input.signal ? { signal: input.signal } : {}),
        },
        "sandbox creation",
        input.signal,
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`E2B sandbox creation failed (HTTP ${response.status}).`);
      }
      const created = parseCreated(await readResponse(response, MAX_CREATE_RESPONSE_BYTES, "sandbox creation"));
      return makeSandbox(http, apiKey, timeoutSeconds, created, input.signal);
    },
  };
}

function makeSandbox(
  http: E2bFetch,
  apiKey: string,
  sandboxTimeoutSeconds: number,
  created: SandboxCreated,
  sandboxSignal?: AbortSignal,
): EphemeralSandbox {
  const sandboxId = created.sandboxID;
  const token = created.envdAccessToken;
  const domain = created.domain;
  const envdUrl = SUPPORTED_DOMAINS.has(domain)
    ? `https://sandbox.${domain}`
    : `https://${ENVD_PORT}-${sandboxId}.${domain}`;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const checkId = (id: string) => {
    if (id !== sandboxId) throw new Error("E2B sandbox id mismatch.");
    if (closed) throw new Error("E2B sandbox is closed.");
  };

  const envdHeaders = (extra: Record<string, string> = {}) => ({
    "E2b-Sandbox-Id": sandboxId,
    "E2b-Sandbox-Port": String(ENVD_PORT),
    "X-Access-Token": token,
    ...extra,
  });

  const envdRequest = async <T>(
    url: string,
    init: RequestInit,
    label: string,
    consume: (response: Response) => Promise<T>,
    timeoutMs = sandboxTimeoutSeconds * 1000,
  ) => {
    const deadline = createDeadline([sandboxSignal, init.signal ?? undefined], timeoutMs);
    try {
      const response = await safeFetch(http, url, { ...init, signal: deadline.signal }, label, deadline.signal);
      return await consume(response);
    } finally {
      deadline.dispose();
    }
  };

  const run = async (
    id: string,
    request: ExecRequest,
    onOutput?: (stream: "stdout" | "stderr", chunk: string) => void,
  ): Promise<ExecResult> => {
    checkId(id);
    const timeoutSeconds = Math.min(request.timeoutSeconds, sandboxTimeoutSeconds);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)
      throw new Error("E2B command timeout must be positive.");
    const deadline = createDeadline([sandboxSignal, request.signal], timeoutSeconds * 1000);
    const stdout = new BoundedText(SANDBOX_LIMITS.stdoutChars);
    const stderr = new BoundedText(SANDBOX_LIMITS.stderrChars);
    let exitCode: number | undefined;
    let endOfStream = false;
    let reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel" | "releaseLock"> | undefined;

    try {
      const response = await safeFetch(
        http,
        `${envdUrl}${PROCESS_PATH}`,
        {
          method: "POST",
          headers: envdHeaders({
            "Content-Type": "application/connect+json",
            "Connect-Protocol-Version": "1",
            "Connect-Timeout-Ms": String(Math.round(timeoutSeconds * 1000)),
          }),
          body: encodeConnectEnvelope({
            process: {
              cmd: "/bin/bash",
              args: ["-l", "-c", request.command],
              ...(request.cwd ? { cwd: request.cwd } : {}),
            },
            stdin: false,
          }),
          signal: deadline.signal,
        },
        "command",
        deadline.signal,
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`E2B command request failed (HTTP ${response.status}).`);
      }
      if (!response.body) throw new Error("E2B command response had no stream.");
      const streamReader = response.body.getReader();
      reader = streamReader;

      await readEnvelopes(streamReader, async (flags, payload) => {
        if (flags & 2) {
          const end = payload.byteLength ? parseJson(payload) : null;
          if (isObject(end) && end.error) throw new Error("E2B process stream reported an error.");
          endOfStream = true;
          return;
        }
        if (flags !== 0) throw new Error("E2B process stream used an unsupported envelope.");
        const responseMessage = parseJson(payload);
        if (!isObject(responseMessage) || !isObject(responseMessage.event))
          throw new Error("E2B process stream had an invalid event.");
        const event = unwrapEvent(responseMessage.event);
        if (event.kind === "data") {
          const output = unwrapOutput(event.value);
          if (output.stdout) {
            const chunk = stdout.push(output.stdout);
            if (chunk) onOutput?.("stdout", chunk);
          }
          if (output.stderr) {
            const chunk = stderr.push(output.stderr);
            if (chunk) onOutput?.("stderr", chunk);
          }
        } else if (event.kind === "end") {
          const code = Number(event.value.exitCode ?? event.value.exit_code);
          if (Number.isFinite(code)) exitCode = code;
        } else if (event.kind !== "start" && event.kind !== "keepalive") {
          throw new Error("E2B process stream had an unknown event.");
        }
      });
      const finalOut = stdout.finish();
      const finalErr = stderr.finish();
      if (deadline.timedOut()) return { exitCode: 124, stdout: finalOut, stderr: finalErr, timedOut: true };
      if (deadline.cancelled())
        return { exitCode: 130, stdout: finalOut, stderr: finalErr, timedOut: false, canceled: { killed: true } };
      if (!endOfStream || exitCode === undefined) throw new Error("E2B process stream ended without a result.");
      return { exitCode, stdout: finalOut, stderr: finalErr, timedOut: false };
    } catch {
      const finalOut = stdout.finish();
      const finalErr = stderr.finish();
      if (deadline.timedOut()) return { exitCode: 124, stdout: finalOut, stderr: finalErr, timedOut: true };
      if (deadline.cancelled())
        return { exitCode: 130, stdout: finalOut, stderr: finalErr, timedOut: false, canceled: { killed: true } };
      throw new Error("E2B command request failed.");
    } finally {
      await reader?.cancel().catch(() => {});
      reader?.releaseLock();
      deadline.dispose();
    }
  };

  const channel: ComputerChannel = {
    exec: (id, request) => run(id, request),
    execStream: (id, request, onOutput) => run(id, request, onOutput),
    async writeFile(id, path, data) {
      checkId(id);
      const safePath = validatePath(path);
      if (data.byteLength > SANDBOX_LIMITS.maxFileBytes)
        throw new Error("E2B file exceeds the sandbox file size limit.");
      const body = new FormData();
      body.append("file", new Blob([new Uint8Array(data)]), safePath);
      await envdRequest(
        `${envdUrl}${FILES_PATH}?path=${encodeURIComponent(safePath)}`,
        {
          method: "POST",
          headers: envdHeaders(),
          body,
        },
        "file write",
        async (response) => {
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            throw new Error(`E2B file write failed (HTTP ${response.status}).`);
          }
          await response.body?.cancel().catch(() => {});
        },
      );
    },
    async readFile(id, path) {
      checkId(id);
      const safePath = validatePath(path);
      return envdRequest(
        `${envdUrl}${FILES_PATH}?path=${encodeURIComponent(safePath)}`,
        { method: "GET", headers: envdHeaders() },
        "file read",
        async (response) => {
          if (response.status === 404) {
            await response.body?.cancel().catch(() => {});
            return null;
          }
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            throw new Error(`E2B file read failed (HTTP ${response.status}).`);
          }
          return readResponse(response, SANDBOX_LIMITS.maxFileBytes, "file read");
        },
      );
    },
    async listFiles(id, path, depth = 1) {
      checkId(id);
      const safePath = validatePath(path, true);
      const listDepth = Number.isFinite(depth) ? Math.max(1, Math.min(6, Math.trunc(depth))) : 1;
      return envdRequest(
        `${envdUrl}${LIST_DIR_PATH}`,
        {
          method: "POST",
          headers: envdHeaders({
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
          }),
          body: JSON.stringify({ path: safePath, depth: listDepth }),
        },
        "file listing",
        async (response) => {
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            throw new Error(`E2B file listing failed (HTTP ${response.status}).`);
          }
          const result = parseJson(await readResponse(response, MAX_ENVELOPE_BYTES, "filesystem response"));
          if (!isObject(result) || !Array.isArray(result.entries)) return [];
          return result.entries.slice(0, 500).flatMap((entry): SandboxFile[] => {
            if (!isObject(entry) || typeof entry.name !== "string") return [];
            const rawPath = typeof entry.path === "string" ? entry.path : entry.name;
            const relativePath = relativeFilePath(rawPath, safePath);
            if (!relativePath) return [];
            const type = entry.type;
            const isDir =
              type === 2 ||
              type === "DIRECTORY" ||
              type === "FILE_TYPE_DIRECTORY" ||
              (isObject(type) && (type.case === "DIRECTORY" || type.case === "directory"));
            const size = Number(entry.size ?? 0);
            return [{ path: relativePath, isDir, size: Number.isFinite(size) ? size : 0 }];
          });
        },
      );
    },
    async pushFile() {
      throw new Error(`pushFile ${UNAVAILABLE}`);
    },
    async pullFile() {
      throw new Error(`pullFile ${UNAVAILABLE}`);
    },
    async pullRefusal(id) {
      checkId(id);
      return UNAVAILABLE;
    },
    async secret() {
      throw new Error(`Secrets ${UNAVAILABLE}`);
    },
  };

  return {
    ...channel,
    id: sandboxId,
    sandboxId,
    async close() {
      if (closePromise) return closePromise;
      closed = true;
      closePromise = (async () => {
        const deadline = createDeadline([], 10_000);
        try {
          const response = await safeFetch(
            http,
            `${API_URL}/sandboxes/${encodeURIComponent(sandboxId)}`,
            {
              method: "DELETE",
              headers: { "X-API-Key": apiKey },
              signal: deadline.signal,
            },
            "sandbox deletion",
            deadline.signal,
          );
          if (!response.ok && response.status !== 404) {
            await response.body?.cancel().catch(() => {});
            throw new Error(`E2B sandbox deletion failed (HTTP ${response.status}).`);
          }
          await response.body?.cancel().catch(() => {});
        } finally {
          deadline.dispose();
        }
      })();
      return closePromise;
    },
  };
}

class BoundedText {
  #decoder = new TextDecoder();
  #value = "";
  #truncated = false;

  constructor(private readonly limit: number) {}

  push(bytes: Uint8Array): string {
    const text = this.#decoder.decode(bytes, { stream: true });
    const before = this.#value;
    this.#append(text);
    return this.#value.slice(before.length);
  }

  finish(): string {
    if (!this.#truncated) this.#append(this.#decoder.decode());
    return this.#value;
  }

  #append(text: string) {
    if (this.#truncated || !text) return;
    const next = this.#value + text;
    if (next.length <= this.limit) {
      this.#value = next;
      return;
    }
    const suffix = "\n[output truncated]";
    this.#value = `${next.slice(0, Math.max(0, this.limit - suffix.length))}${suffix}`.slice(0, this.limit);
    this.#truncated = true;
  }
}

function createDeadline(signals: (AbortSignal | undefined)[], timeoutMs: number) {
  const controller = new AbortController();
  const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  let timedOut = false;
  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    controller.abort();
  };
  for (const signal of active) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cancelled: () => cancelled,
    dispose() {
      clearTimeout(timer);
      for (const signal of active) signal.removeEventListener("abort", onAbort);
    },
  };
}

async function safeFetch(
  http: E2bFetch,
  input: string | Request | URL,
  init: RequestInit,
  label: string,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await http(input, init);
  } catch {
    if (signal?.aborted) throw new Error("E2B request aborted.");
    throw new Error(`E2B ${label} request failed.`);
  }
}

async function readResponse(response: Response, maxBytes: number, label: string): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`E2B ${label} exceeded its size limit.`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("E2B ")) throw error;
    throw new Error(`E2B ${label} response failed.`);
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function readEnvelopes(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel" | "releaseLock">,
  onEnvelope: (flags: number, payload: Uint8Array) => void | Promise<void>,
): Promise<void> {
  const frame = new Uint8Array(MAX_ENVELOPE_BYTES + 5);
  let used = 0;
  let expected = -1;
  let streamEnded = false;
  while (!streamEnded) {
    const { done, value } = await reader.read();
    if (done) break;
    let offset = 0;
    while (offset < value.byteLength) {
      const copyLength =
        expected < 0
          ? Math.min(5 - used, value.byteLength - offset)
          : Math.min(5 + expected - used, value.byteLength - offset);
      frame.set(value.subarray(offset, offset + copyLength), used);
      used += copyLength;
      offset += copyLength;
      if (expected < 0 && used === 5) {
        expected = new DataView(frame.buffer).getUint32(1, false);
        if (expected > MAX_ENVELOPE_BYTES) throw new Error("E2B process stream frame exceeded its size limit.");
      }
      if (expected >= 0 && used === 5 + expected) {
        const flags = frame[0] ?? 0;
        await onEnvelope(flags, frame.subarray(5, used));
        streamEnded = (flags & 2) !== 0;
        used = 0;
        expected = -1;
        if (streamEnded) break;
      }
    }
  }
  if (!streamEnded && used !== 0) throw new Error("E2B process stream ended mid-envelope.");
}

function parseCreated(value: Uint8Array): SandboxCreated {
  const parsed = parseJson(value);
  if (
    !isObject(parsed) ||
    typeof parsed.sandboxID !== "string" ||
    !/^[a-z0-9-]+$/i.test(parsed.sandboxID) ||
    typeof parsed.envdAccessToken !== "string" ||
    typeof parsed.domain !== "string" ||
    !/^[a-z0-9.-]+$/i.test(parsed.domain)
  )
    throw new Error("E2B sandbox creation returned an invalid response.");
  return {
    sandboxID: parsed.sandboxID,
    envdAccessToken: parsed.envdAccessToken,
    domain: parsed.domain,
  };
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("E2B returned invalid JSON.");
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrapEvent(value: JsonObject): { kind: string; value: JsonObject } {
  const event = isObject(value.event) ? value.event : value;
  for (const kind of ["start", "data", "end", "keepalive"]) {
    if (isObject(event[kind])) return { kind, value: event[kind] as JsonObject };
  }
  if (typeof event.case === "string" && isObject(event.value)) return { kind: event.case, value: event.value };
  throw new Error("E2B process stream had an invalid event.");
}

function unwrapOutput(value: JsonObject): { stdout: Uint8Array | null; stderr: Uint8Array | null } {
  const output = isObject(value.output) ? value.output : value;
  const caseName = typeof output.case === "string" ? output.case : null;
  const encodedStdout = output.stdout ?? (caseName === "stdout" ? output.value : undefined);
  const encodedStderr = output.stderr ?? (caseName === "stderr" ? output.value : undefined);
  return {
    stdout: decodeBytes(encodedStdout),
    stderr: decodeBytes(encodedStderr),
  };
}

function decodeBytes(value: unknown): Uint8Array | null {
  if (typeof value !== "string") return null;
  try {
    return new Uint8Array(Buffer.from(value, "base64"));
  } catch {
    throw new Error("E2B process stream contained invalid output.");
  }
}

function validatePath(path: string, allowRoot = false): string {
  if (
    path.includes("\0") ||
    path.includes("\\") ||
    path.startsWith("/") ||
    path.length > 2048 ||
    path.split("/").some((part) => part === "..")
  )
    throw new Error("E2B sandbox path is invalid.");
  const result = path
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
  if (!result && !allowRoot) throw new Error("E2B sandbox path is invalid.");
  return result;
}

function relativeFilePath(path: string, base: string): string {
  let relative = path.replace(/^\/home\/[^/]+\/?/, "");
  if (relative.startsWith("/")) return "";
  if (base && relative.startsWith(`${base}/`)) relative = relative.slice(base.length + 1);
  return validatePath(relative, true);
}
