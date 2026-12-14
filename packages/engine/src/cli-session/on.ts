import { and, type Database, eq, schema } from "@talos/db";

/** Whether the agent runs as a CLI session (an agent that isn't there reads off). */
export async function cliSessionOn(db: Pick<Database, "select">, orgId: string, agentId: string): Promise<boolean> {
  const [row] = await db
    .select({ on: schema.agents.cliSession })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
  return row?.on === true;
}
