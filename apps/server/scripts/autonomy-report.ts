/**
 * The daily stall-and-noise report (`autonomy-report.ts` in the engine) as a table, for the people who run the
 * server, ending with the day's resolution rate by brain and its least resolved agents (ADR 0097, addendum
 * 2026-11-20). Reads only.
 *
 *   bun run report:autonomy [--day YYYY-MM-DD] [--org <workspace id>]
 *
 * `--day`: a UTC day, yesterday by default. `--org`: that workspace alone, whatever its state; else every active one.
 * In the server's container: `docker compose exec agentes bun run report:autonomy`.
 */
import { parseArgs } from "node:util";
import { loadConfig } from "@talos/config";
import { createDatabase } from "@talos/db";
// Direct modules, not the package root: the production image bundles these scripts and the root's circular graph
// leaves report constants unset in that bundle.
import { autonomyReport, autonomyTable } from "@talos/engine/autonomy-report";

const { values } = parseArgs({ options: { day: { type: "string" }, org: { type: "string" } } });
const day = values.day ?? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) {
  console.error("--day takes a UTC day, like 2026-10-30");
  process.exit(2);
}
if (values.org && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(values.org)) {
  console.error("--org takes a workspace's id");
  process.exit(2);
}

const config = loadConfig();
const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
try {
  const report = await autonomyReport(database.db, { day, orgId: values.org ?? null, router: config.ROUTER_ENABLED });
  console.log(autonomyTable(report));
} finally {
  await database.close();
}
