import { describe, expect, test } from "bun:test";
import { createKiriSandboxLauncher, type KiriCommandResult } from "../src/kiri-launcher";

const owner = "a".repeat(64);
const other = "b".repeat(64);
const machine = "machine-1";
const org = "org-1";
const label = "talos.agent-computer";
const labels = (installation = owner) => ({
  [label]: "true",
  [`${label}.installation`]: installation,
  [`${label}.org`]: org,
  [`${label}.machine`]: machine,
});
const reply = (code: number, json: unknown = {}) => ({
  exitCode: 0,
  stdout: `${JSON.stringify(json)}\n${code}`,
  stderr: "",
});
const inspect = (installation = owner) => ({
  Id: "container-1",
  Config: { Labels: labels(installation) },
  State: { Running: true },
});
type Request = { method: string; url: string; argv: string[] };

function launcher(mock: (r: Request) => KiriCommandResult) {
  const seen: Request[] = [];
  let sync = 0;
  const run = (argv: string[]) => {
    const url = (argv.find((arg) => arg.startsWith("http://localhost/")) ?? "").slice("http://localhost".length);
    const methodIndex = argv.indexOf("-X");
    const method = methodIndex < 0 ? "GET" : (argv[methodIndex + 1] ?? "GET");
    const request = { method, url, argv };
    seen.push(request);
    return mock(request);
  };
  const subject = createKiriSandboxLauncher(
    Object.assign(
      {
        root: "/tmp/no-enrollment-for-unit-fakes",
        serverUrl: "https://talos.example",
        image: "talos:test",
        installationId: owner,
        run,
      },
      {
        runSync: (argv: string[]) => {
          sync++;
          return run(argv);
        },
      },
    ),
  );
  return { subject, seen, syncCalls: () => sync };
}

describe("Kiri defensive lifecycle bounds", () => {
  test("runner probes and stop use async operations, validated labels, and curl deadlines", async () => {
    const { subject, seen, syncCalls } = launcher(({ url }) =>
      url.endsWith("/json") ? reply(200, inspect()) : reply(204),
    );
    expect(await subject.running(org, machine)).toBe(true);
    await subject.stop(org, machine);
    expect(syncCalls()).toBe(0);
    expect(seen.every(({ argv }) => argv.includes("--connect-timeout") && argv.includes("--max-time"))).toBe(true);
    expect(seen.map(({ method, url, argv }) => [method, url, argv[argv.indexOf("--max-time") + 1]])).toEqual([
      ["GET", "/containers/talos-computer-machine-1/json", "3"],
      ["GET", "/containers/talos-computer-machine-1/json", "3"],
      ["POST", "/containers/container-1/stop?t=2", "30"],
    ]);
  });

  test("refuses a foreign container before starting, stopping, or purging it", async () => {
    const { subject, seen } = launcher(({ url }) => {
      if (url.startsWith("/images/")) return reply(200, { Id: "image-current" });
      if (url.endsWith("/json")) return reply(200, inspect(other));
      if (url.startsWith("/containers/create")) return reply(409);
      return reply(204);
    });
    await expect(Promise.resolve().then(() => subject.start(org, machine))).rejects.toThrow("ownership");
    await expect(Promise.resolve().then(() => subject.stop(org, machine))).rejects.toThrow("ownership");
    await expect(Promise.resolve().then(() => subject.purge?.(org, machine))).rejects.toThrow("ownership");
    expect(seen.filter(({ method, url }) => method !== "GET" && !url.startsWith("/containers/create"))).toHaveLength(0);
  });

  test("does not delete a volume whose owner differs even when the matching container is absent", async () => {
    const { subject, seen } = launcher(({ method, url }) =>
      method === "DELETE"
        ? reply(204)
        : url.startsWith("/volumes/")
          ? reply(200, { Name: "talos-computer-machine-1", Labels: labels(other) })
          : reply(404),
    );
    await expect(Promise.resolve().then(() => subject.purge?.(org, machine))).rejects.toThrow("ownership");
    expect(seen.filter(({ method }) => method === "DELETE")).toHaveLength(0);
  });

  test("shutdown independently filters results and never stops another installation or unlabeled runner", async () => {
    const { subject, seen, syncCalls } = launcher(({ url }) =>
      url.startsWith("/containers/json?")
        ? reply(200, [
            { Id: "ours", Labels: labels() },
            { Id: "foreign", Labels: labels(other) },
            { Id: "legacy", Labels: { [label]: "true" } },
          ])
        : reply(204),
    );
    await subject.stopAll();
    expect(seen.filter(({ method }) => method === "POST").map(({ url }) => url)).toEqual(["/containers/ours/stop?t=2"]);
    expect(syncCalls()).toBe(0);
    expect(seen.every(({ argv }) => argv.includes("--max-time"))).toBe(true);
  });

  test("distinguishes Kiri socket failures from a stopped runner and propagates stop refusal", async () => {
    const { subject } = launcher(({ method }) =>
      method === "GET" ? reply(200, inspect()) : reply(503, { message: "unavailable" }),
    );
    await expect(Promise.resolve().then(() => subject.stop(org, machine))).rejects.toThrow();
    const unavailable = launcher(() => ({ exitCode: 28, stdout: "", stderr: "timed out" }));
    await expect(Promise.resolve().then(() => unavailable.subject.running(org, machine))).rejects.toThrow();
  });
});
