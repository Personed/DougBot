/**
 * The kettle shop (`packages/engine/eval/browser/kettle-shop.ts`, ADR 0054) through the runner as a computer runs it:
 * the runner's `BrowserManager` with its own Chrome and `agent-browser`, every action a `browser.batch` after a
 * simulated server↔runner round trip. Shows what the runner's own work costs (its checks, the quick open).
 *
 *   EVAL_KETTLE_RUNS=10 bun apps/server/scripts/kettle-runner.ts
 *   EVAL_KETTLE_RECORD=/path/to/dir bun apps/server/scripts/kettle-runner.ts   # one more run, its frames saved
 *   EVAL_PLAIN_INPUT=1 …   # clicks and keys without a person's rhythm (`BrowserManagerOptions.plainInput`)
 *
 * Needs TYPESAFE_API_KEY, `agent-browser` (`AGENT_BROWSER_BIN`) and a Chrome (`EVAL_CHROME`, default google-chrome).
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentBrowserBin } from "../../../packages/engine/eval/browser/harness";
import { type KettleRun, runKettle, startKettleShop } from "../../../packages/engine/eval/browser/kettle-shop";
import type { BrowserLink, BrowserReply } from "../../../packages/engine/src/browser/surface";
import { createTargetCache } from "../../../packages/engine/src/screen";
import { BrowserManager } from "../runner/browser";
import { agentWorkspace } from "../runner/paths";

const RUNS = Number(process.env.EVAL_KETTLE_RUNS ?? 3);
const RTT_MS = Number(process.env.EVAL_BROWSER_RTT_MS ?? 60);
const RECORD = process.env.EVAL_KETTLE_RECORD;
const agent = { id: "01a142cb-489d-7000-87a3-efb5adb382ca", handle: "bench" };

const home = mkdtempSync(path.join(os.tmpdir(), "kettle-runner-"));
const workspace = path.join(home, "ws");
mkdirSync(workspace, { recursive: true });
const manager = new BrowserManager({
  home,
  userHome: home,
  log: (line) => {
    if (process.env.EVAL_VERBOSE) console.error(`[runner] ${line}`);
  },
  send: () => true,
  secret: async () => null,
  command: [agentBrowserBin()],
  chrome: () => process.env.EVAL_CHROME ?? "/usr/bin/google-chrome",
  // The shop is on this machine's loopback.
  privateNetwork: () => true,
  // `EVAL_PLAIN_INPUT=1`: clicks and keys without a person's rhythm, to weigh what it costs.
  plainInput: process.env.EVAL_PLAIN_INPUT === "1",
});
const folder = await agentWorkspace(workspace, agent);

const trip = () => (RTT_MS > 0 ? Bun.sleep(RTT_MS) : Promise.resolve());
const reply = (a: { success: boolean; data?: unknown; error?: string }): BrowserReply =>
  a.success ? { ok: true, data: a.data ?? null } : { ok: false, text: a.error ?? "the command failed" };
const runnerLink: BrowserLink = {
  async act(c) {
    await trip();
    return reply(await manager.act(agent, folder, { op: "browser.act", ...c }));
  },
  async batch(commands) {
    await trip();
    const r = await manager.batch(agent, folder, { op: "browser.batch", commands });
    return r.answers.map(reply);
  },
  capture: async () => null,
};

/** The runner's Chrome's DevTools port, from the file Chrome writes in its profile. */
function devtoolsPort(): number | null {
  const walk = (dir: string): string | null => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (name === "DevToolsActivePort") return p;
      try {
        if (statSync(p).isDirectory()) {
          const found = walk(p);
          if (found) return found;
        }
      } catch {
        // gone meanwhile
      }
    }
    return null;
  };
  const file = walk(home);
  const port = file ? Number(readFileSync(file, "utf8").split("\n")[0]) : Number.NaN;
  return Number.isFinite(port) ? port : null;
}

/**
 * Frames of the agent's page while one run goes, by DevTools' screencast on the page's own socket (a second client,
 * as a person's live view is): each frame saved with its time from the run's start, for the recording.
 */
async function recordFrames(dir: string) {
  mkdirSync(dir, { recursive: true });
  const port = devtoolsPort();
  if (!port) throw new Error("no DevTools port for the runner's Chrome");
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; id: string }[];
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no page to record");
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${page.id}`);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const send = (method: string, params: Record<string, unknown> = {}) =>
    ws.send(JSON.stringify({ id: ++id, method, params }));
  const frames: { file: string; at: number }[] = [];
  let t0 = performance.now();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { method?: string; params?: { data: string; sessionId: number } };
    if (m.method !== "Page.screencastFrame" || !m.params) return;
    const file = path.join(dir, `f${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(m.params.data, "base64"));
    frames.push({ file, at: performance.now() - t0 });
    send("Page.screencastFrameAck", { sessionId: m.params.sessionId });
  };
  send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: 900, maxHeight: 700, everyNthFrame: 1 });
  return {
    start: () => {
      t0 = performance.now();
      frames.length = 0;
    },
    stop: () => {
      send("Page.stopScreencast");
      ws.close();
      return frames;
    },
  };
}

const shop = startKettleShop();
try {
  // The agent's Chrome started, outside the timing (a computer's is warm: `browser.warm`).
  await manager.act(agent, folder, { op: "browser.act", command: "open", args: ["about:blank"], timeoutSeconds: 60 });
  const print = (run: KettleRun, i: number) => console.log(JSON.stringify({ run: i + 1, ...run }));
  const out = await runKettle({
    url: shop.url,
    runs: RUNS,
    warm: process.env.EVAL_KETTLE_WARM === "1",
    link: () => ({ link: runnerLink }),
    onRun: print,
  });
  console.log(`p50 ${out.p50Ms} ms over ${RUNS} runs (rtt ${RTT_MS} ms)`);
  const reportDir = path.join(import.meta.dir, "..", "..", "..", "packages", "engine", "eval", "out");
  mkdirSync(reportDir, { recursive: true });
  const reportFile = path.join(reportDir, `kettle-runner-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(reportFile, JSON.stringify({ rttMs: RTT_MS, ...out }, null, 2));
  console.log(reportFile);
  if (RECORD) {
    // Warm: runs outside the recording first, so the recorded one finds its targets in the site memory.
    const cache = createTargetCache();
    if (process.env.EVAL_KETTLE_WARM === "1") {
      await runKettle({ url: shop.url, runs: 3, cache, link: () => ({ link: runnerLink }) });
    }
    await manager.act(agent, folder, { op: "browser.act", command: "open", args: ["about:blank"], timeoutSeconds: 30 });
    const rec = await recordFrames(path.join(RECORD, "frames"));
    await Bun.sleep(300);
    rec.start();
    const one = await runKettle({ url: shop.url, runs: 1, cache, link: () => ({ link: runnerLink }) });
    await Bun.sleep(600);
    const frames = rec.stop();
    const run = one.runs[0] as KettleRun;
    writeFileSync(
      path.join(RECORD, "run.json"),
      JSON.stringify({ run, frames: frames.map((f) => ({ ...f, file: path.basename(f.file) })) }, null, 2),
    );
    console.log(`recorded ${frames.length} frames: ${run.ms} ms, saw "${run.saw}"`);
  }
} finally {
  shop.stop();
  await manager
    .act(agent, folder, { op: "browser.act", command: "close", args: [], timeoutSeconds: 30 })
    .catch(() => undefined);
  await (manager as unknown as { closeAll?: () => Promise<void> }).closeAll?.();
  rmSync(home, { recursive: true, force: true });
  process.exit(0);
}
