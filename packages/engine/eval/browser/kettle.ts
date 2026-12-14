/**
 * The kettle shop (`kettle-shop.ts`) through `agent-browser` alone, with a simulated server↔runner
 * round trip; `apps/server/scripts/kettle-runner.ts` runs it through the runner as computers do.
 *
 *   bun run packages/engine/eval/browser/kettle.ts
 *   EVAL_KETTLE_RUNS=10 EVAL_FAST_OPEN=1 bun run packages/engine/eval/browser/kettle.ts
 *
 * Needs TYPESAFE_API_KEY (Jev finds the targets) and `agent-browser` (`AGENT_BROWSER_BIN`).
 */
import type { BrowserBatchCommand } from "@talos/adapters";
import type { BrowserLink } from "../../src/browser/surface";
import { cli, cliLink, newMeter, sum, writeReport } from "./harness";
import { runKettle, startKettleShop } from "./kettle-shop";

const RUNS = Number(process.env.EVAL_KETTLE_RUNS ?? 3);
const RTT_MS = Number(process.env.EVAL_BROWSER_RTT_MS ?? 60);

/**
 * `EVAL_FAST_OPEN=1`: what an `open` costs when it returns once the document is there instead of after every image,
 * as the runner's `openQuick` does: here a script navigation, the estimate only (the runner checks the site of a
 * real `open`, which a script would go around).
 */
const FAST_OPEN = process.env.EVAL_FAST_OPEN === "1";
function fastOpen(link: BrowserLink): BrowserLink {
  if (!FAST_OPEN) return link;
  const swap = (c: BrowserBatchCommand): BrowserBatchCommand =>
    c.command === "open" ? { ...c, command: "eval", args: [`location.href = ${JSON.stringify(c.args[0])}; 1`] } : c;
  return { ...link, act: (c) => link.act(swap(c)), batch: (cs) => link.batch(cs.map(swap)) };
}

const shop = startKettleShop();
try {
  await cli(["open", "about:blank"]); // the browser started, outside the timing
  const out = await runKettle({
    url: shop.url,
    runs: RUNS,
    link: () => {
      const meter = newMeter();
      return {
        link: fastOpen(cliLink({ rttMs: RTT_MS, fast: true, meter })),
        extra: () => ({
          browserMs: sum(meter.commands.map((c) => c.ms)),
          roundTrips: meter.roundTrips,
          trail: meter.commands.map((c) => `${c.command}:${c.ms}`),
        }),
      };
    },
    onRun: (run) => console.log(JSON.stringify(run)),
  });
  console.log(`p50 ${out.p50Ms} ms over ${RUNS} runs`);
  console.log(await writeReport("kettle", { rttMs: RTT_MS, fastOpen: FAST_OPEN, ...out }));
} finally {
  shop.stop();
  await cli(["close"]);
}
