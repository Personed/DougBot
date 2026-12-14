import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { createE2bSandboxes, decodeConnectEnvelope, encodeConnectEnvelope } from "../src/ephemeral-sandbox";
import { SANDBOX_LIMITS } from "../src/sandbox";

const API_KEY = "e2b-api-secret";
const ACCESS_TOKEN = "sandbox-access-secret";
const CREATED = { sandboxID: "sandbox-123", envdAccessToken: ACCESS_TOKEN, domain: "e2b.app" };
type TestFetch = NonNullable<Parameters<typeof createE2bSandboxes>[0]["fetch"]>;

function frame(value: unknown, flags = 0) {
  const bytes = encodeConnectEnvelope(value);
  bytes[0] = flags;
  return bytes;
}

function streamResponse(...frames: Uint8Array[]) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const bytes of frames) controller.enqueue(bytes);
        controller.close();
      },
    }),
    { status: 200 },
  );
}

const processEvent = (event: Record<string, unknown>) => ({ event });

describe("E2B Connect envelopes", () => {
  test("encodes and decodes JSON frames, including end-of-stream errors", () => {
    const data = processEvent({ data: { output: { case: "stdout", value: Buffer.from("hello").toString("base64") } } });
    expect(decodeConnectEnvelope(encodeConnectEnvelope(data))).toEqual({ flags: 0, payload: data });

    const endError = { error: { code: "internal", message: "private upstream detail" } };
    expect(decodeConnectEnvelope(frame(endError, 2))).toEqual({ flags: 2, payload: endError });
  });
});

describe("E2B ephemeral sandbox", () => {
  test("creates, executes, and deletes the sandbox in order", async () => {
    const calls: { url: string; method: string; init?: RequestInit }[] = [];
    const http: TestFetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, init });
      if (url.endsWith("/v2/sandboxes")) return new Response(JSON.stringify(CREATED), { status: 201 });
      if (url.endsWith("/process.Process/Start")) {
        return streamResponse(
          frame(processEvent({ data: { output: { case: "stdout", value: Buffer.from("hello").toString("base64") } } })),
          frame(processEvent({ end: { exitCode: 0 } })),
          frame({}, 2),
        );
      }
      if (url.endsWith("/sandboxes/sandbox-123")) return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url}`);
    };
    const provider = createE2bSandboxes({ apiKey: API_KEY, template: "base", timeoutSeconds: 120, fetch: http });
    const sandbox = await provider.open({ orgId: "org-1", agentId: "agent-1" });
    const result = await sandbox.exec(sandbox.sandboxId, { command: "echo hello", timeoutSeconds: 30 });
    await sandbox.close();

    expect(result).toEqual({ exitCode: 0, stdout: "hello", stderr: "", timedOut: false });
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "POST https://api.e2b.app/v2/sandboxes",
      "POST https://sandbox.e2b.app/process.Process/Start",
      "DELETE https://api.e2b.app/sandboxes/sandbox-123",
    ]);
    expect(calls[0]?.init?.headers).toMatchObject({ "X-API-Key": API_KEY });
    expect(calls[1]?.init?.headers).toMatchObject({ "X-Access-Token": ACCESS_TOKEN });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ templateID: "base", timeout: 120 });
    expect(decodeConnectEnvelope(calls[1]?.init?.body as Uint8Array).payload).toEqual({
      process: { cmd: "/bin/bash", args: ["-l", "-c", "echo hello"] },
      stdin: false,
    });
  });

  test("rejects Connect end-of-stream errors without exposing their detail", async () => {
    const http: TestFetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/v2/sandboxes")) return new Response(JSON.stringify(CREATED), { status: 201 });
      if (url.endsWith("/process.Process/Start"))
        return streamResponse(frame({ error: { code: "internal", message: ACCESS_TOKEN } }, 3));
      if (url.endsWith("/sandboxes/sandbox-123")) return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url}`);
    };
    const sandbox = await createE2bSandboxes({
      apiKey: API_KEY,
      template: "base",
      timeoutSeconds: 120,
      fetch: http,
    }).open({ orgId: "org-1", agentId: "agent-1" });
    await expect(sandbox.exec(sandbox.sandboxId, { command: "echo", timeoutSeconds: 30 })).rejects.toThrow(
      "E2B command request failed.",
    );
    await sandbox.close();
  });

  test("truncates stdout at the shared cap", async () => {
    const http: TestFetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v2/sandboxes")) return new Response(JSON.stringify(CREATED), { status: 201 });
      if (url.endsWith("/process.Process/Start")) {
        return streamResponse(
          frame(
            processEvent({
              data: {
                output: {
                  case: "stdout",
                  value: Buffer.from("x".repeat(SANDBOX_LIMITS.stdoutChars + 500)).toString("base64"),
                },
              },
            }),
          ),
          frame(processEvent({ end: { exitCode: 0 } })),
          frame({}, 2),
        );
      }
      if (url.endsWith("/sandboxes/sandbox-123")) return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url} ${init?.method}`);
    };
    const sandbox = await createE2bSandboxes({
      apiKey: API_KEY,
      template: "base",
      timeoutSeconds: 120,
      fetch: http,
    }).open({ orgId: "org-1", agentId: "agent-1" });
    const result = await sandbox.exec(sandbox.sandboxId, { command: "yes", timeoutSeconds: 30 });
    await sandbox.close();

    expect(result.stdout.length).toBe(SANDBOX_LIMITS.stdoutChars);
    expect(result.stdout).toEndWith("[output truncated]");
  });

  test.each([
    ["timeout", false],
    ["abort", true],
  ] as const)("deletes after command %s", async (mode, aborts) => {
    const calls: string[] = [];
    const controller = new AbortController();
    const http: TestFetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/v2/sandboxes")) return new Response(JSON.stringify(CREATED), { status: 201 });
      if (url.endsWith("/process.Process/Start")) {
        const signal = init?.signal as AbortSignal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              signal.addEventListener("abort", () => stream.error(new Error("aborted")), { once: true });
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/sandboxes/sandbox-123")) return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url}`);
    };
    const sandbox = await createE2bSandboxes({
      apiKey: API_KEY,
      template: "base",
      timeoutSeconds: 120,
      fetch: http,
    }).open({ orgId: "org-1", agentId: "agent-1" });
    const command = sandbox.exec(sandbox.sandboxId, {
      command: "sleep 60",
      timeoutSeconds: mode === "timeout" ? 0.02 : 30,
      ...(aborts ? { signal: controller.signal } : {}),
    });
    if (aborts) setTimeout(() => controller.abort(), 10);
    const result = await command;
    await sandbox.close();

    expect(result.timedOut).toBe(!aborts);
    expect(result.canceled).toEqual(aborts ? { killed: true } : undefined);
    expect(calls.at(-1)).toBe("DELETE https://api.e2b.app/sandboxes/sandbox-123");
  });

  test("uses the SDK-compatible file endpoints and refuses unsupported machine operations", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const http: TestFetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/v2/sandboxes")) return new Response(JSON.stringify(CREATED), { status: 201 });
      if (url.includes("/files?path=notes.md") && init?.method === "POST") return new Response(null, { status: 201 });
      if (url.includes("/files?path=notes.md") && init?.method === "GET")
        return new Response(new TextEncoder().encode("saved"), { status: 200 });
      if (url.endsWith("/filesystem.Filesystem/ListDir")) {
        return new Response(
          JSON.stringify({
            entries: [{ name: "notes.md", path: "/home/user/notes.md", size: "5", type: "FILE_TYPE_FILE" }],
          }),
          {
            status: 200,
          },
        );
      }
      if (url.endsWith("/sandboxes/sandbox-123")) return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url}`);
    };
    const sandbox = await createE2bSandboxes({
      apiKey: API_KEY,
      template: "base",
      timeoutSeconds: 120,
      fetch: http,
    }).open({ orgId: "org-1", agentId: "agent-1" });
    await sandbox.writeFile(sandbox.sandboxId, "notes.md", new TextEncoder().encode("saved"));
    expect(new TextDecoder().decode((await sandbox.readFile(sandbox.sandboxId, "notes.md")) ?? new Uint8Array())).toBe(
      "saved",
    );
    expect(await sandbox.listFiles(sandbox.sandboxId, "", 2)).toEqual([{ path: "notes.md", isDir: false, size: 5 }]);
    const listCall = calls.find((call) => call.url.endsWith("/filesystem.Filesystem/ListDir"));
    expect(listCall?.init?.headers).toMatchObject({
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    });
    expect(JSON.parse(String(listCall?.init?.body))).toEqual({ path: "", depth: 2 });
    await expect(
      sandbox.pushFile(sandbox.sandboxId, "notes.md", { url: "", uploadId: "", maxBytes: 1 }),
    ).rejects.toThrow("not available in the ephemeral environment");
    await expect(sandbox.pullFile(sandbox.sandboxId, "notes.md", { url: "", pullId: "", size: 0 })).rejects.toThrow(
      "not available in the ephemeral environment",
    );
    expect(await sandbox.pullRefusal(sandbox.sandboxId)).toContain("not available in the ephemeral environment");
    await expect(sandbox.secret(sandbox.sandboxId, {} as never)).rejects.toThrow(
      "not available in the ephemeral environment",
    );
    await sandbox.close();
    expect(
      calls.find((call) => call.url.includes("/files?path=notes.md") && call.init?.method === "POST")?.init?.body,
    ).toBeInstanceOf(FormData);
  });

  test("masks API keys and access tokens from request errors", async () => {
    const creation = createE2bSandboxes({
      apiKey: API_KEY,
      template: "base",
      timeoutSeconds: 120,
      fetch: async () => {
        throw new Error(`request failed with ${API_KEY}`);
      },
    });
    await expect(creation.open({ orgId: "org-1", agentId: "agent-1" })).rejects.toThrow(
      "E2B sandbox creation request failed.",
    );

    const http: TestFetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/v2/sandboxes")) return new Response(JSON.stringify(CREATED), { status: 201 });
      if (url.endsWith("/process.Process/Start")) throw new Error(`request failed with ${API_KEY} ${ACCESS_TOKEN}`);
      if (url.endsWith("/sandboxes/sandbox-123")) return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url}`);
    };
    const sandbox = await createE2bSandboxes({
      apiKey: API_KEY,
      template: "base",
      timeoutSeconds: 120,
      fetch: http,
    }).open({ orgId: "org-1", agentId: "agent-1" });
    await expect(sandbox.exec(sandbox.sandboxId, { command: "echo", timeoutSeconds: 30 })).rejects.toThrow(
      "E2B command request failed.",
    );
    await sandbox.close();
  });
});
