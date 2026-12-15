/**
 * Whether Jev was right (docs/adr/doug-0135-jev-outcomes.md), as tables for the people who run the server: each
 * judgment kind's volume, fallbacks, failures, latency and how often the judge was unsure, and how often the router's
 * pick held, by strategy. Reads only; numbers and words of fixed lists, nothing anyone wrote.
 *
 *   bun run report:jev [--days N] [--org <workspace id>]
 *
 * `--days`: the last N days, 7 by default (judgments are kept 30). In the server's container:
 * `docker compose exec agentes bun run report:jev`.
 */
import { parseArgs } from "node:util";
import { loadConfig } from "@talos/config";
import { createDatabase } from "@talos/db";
// Direct modules, not the package root: the production image bundles these scripts and the root's circular graph
// leaves report constants unset in that bundle.
import { jevReport, jevTable } from "@talos/engine/jev-outcomes";
import { tuningTable } from "@talos/engine/jev-tuning";

const { values } = parseArgs({ options: { days: { type: "string" }, org: { type: "string" } } });
const days = Number(values.days ?? 7);
if (!Number.isInteger(days) || days < 1 || days > 30) {
  console.error("--days takes a whole number from 1 to 30");
  process.exit(2);
}
if (values.org && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(values.org)) {
  console.error("--org takes a workspace's id");
  process.exit(2);
}

const config = loadConfig();
const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
try {
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  console.log(jevTable(await jevReport(database.db, { since, until, orgId: values.org ?? null })));
  console.log(`\n${await tuningTable(database.db)}`);
} finally {
  await database.close();
}
