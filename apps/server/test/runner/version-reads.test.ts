import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExecutorRun, fileStamp, readVersion, type VersionReads } from "../../runner/executors";

/** A CLI's `--version` is read again only when its file changed (size or modification time). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function cli(body = "#!/bin/sh\necho 1.0.0\n") {
  const dir = mkdtempSync(join(tmpdir(), "version-reads-"));
  dirs.push(dir);
  const file = join(dir, "fakecli");
  writeFileSync(file, body, { mode: 0o755 });
  return file;
}
function counting(answer: () => { status: number | null; stdout: string; error?: unknown }) {
  const calls: string[] = [];
  const run: ExecutorRun = (command) => {
    calls.push(command);
    return answer();
  };
  return { run, calls };
}

test("an unchanged file answers from the last good read; a changed one is read again", async () => {
  const file = cli();
  let version = "1.0.0";
  const { run, calls } = counting(() => ({ status: 0, stdout: `${version}\n` }));
  const reads: VersionReads = new Map();
  expect((await readVersion(run, file, reads)).stdout).toBe("1.0.0\n");
  expect((await readVersion(run, file, reads)).stdout).toBe("1.0.0\n");
  expect(calls).toHaveLength(1);
  version = "2.0.0";
  writeFileSync(file, "#!/bin/sh\necho 2.0.0 with more bytes\n");
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  expect((await readVersion(run, file, reads)).stdout).toBe("2.0.0\n");
  expect(calls).toHaveLength(2);
});

test("a failed read is never kept, nor one of a file that isn't on disk", async () => {
  const file = cli();
  let ok = false;
  const { run, calls } = counting(() => (ok ? { status: 0, stdout: "1.0.0\n" } : { status: 1, stdout: "" }));
  const reads: VersionReads = new Map();
  expect((await readVersion(run, file, reads)).status).toBe(1);
  ok = true;
  expect((await readVersion(run, file, reads)).status).toBe(0);
  expect(calls).toHaveLength(2);
  const gone = counting(() => ({ status: 0, stdout: "1.0.0\n" }));
  await readVersion(gone.run, "/nowhere/talos-no-such-cli", reads);
  await readVersion(gone.run, "/nowhere/talos-no-such-cli", reads);
  expect(gone.calls).toHaveLength(2);
  expect(fileStamp("relative/path")).toBeNull();
});

test("a stand-in run is never answered from the kept reads", async () => {
  const file = cli();
  const a = counting(() => ({ status: 0, stdout: "1.0.0\n" }));
  await readVersion(a.run, file);
  await readVersion(a.run, file);
  expect(a.calls).toHaveLength(2);
});
