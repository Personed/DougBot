import { afterEach, describe, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { calendarConnection, customScope, frameioConnections, grantScopes } from "../src";
import { composioToolkitUrl } from "../src/connectors/presets";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

/** A live connection of a preset by its address, the team's or one person's (ADR 0099 addendum 2026-11-15). */
async function connection(serverUrl: string, label: string, ownerUserId: string | null) {
  const id = crypto.randomUUID();
  const [row] = await f.db
    .insert(schema.connectorConnections)
    .values({
      id,
      orgId: f.org.id,
      connector: `custom:${id}`,
      label,
      toolPrefix: `${label.toLowerCase().replace(/\W+/g, "_")}_${id.slice(0, 4)}`,
      serverUrl,
      authType: "none",
      ownerUserId,
    })
    .returning();
  if (!row) throw new Error("no connection");
  return row;
}

// What this instance reads through a workspace's connection on its own (not in a run a person is behind) takes the
// team's only: a person's own serves only runs they are behind.
describe("this instance's own readers take the team's connections only", () => {
  test("Frame.io's webhook never reads through someone's own Frame.io", async () => {
    f = await setup();
    const walter = await addMember(f.db, f.org.id, "member", "walter");
    await connection("https://mcp.frame.io/v1/mcp", "Frame.io", walter.id);
    expect(await frameioConnections(f.db, f.org.id)).toEqual([]);
    const team = await connection("https://mcp.frame.io/v1/mcp", "Frame.io 2", null);
    expect((await frameioConnections(f.db, f.org.id)).map((c) => c.id)).toEqual([team.id]);
  });

  test("the right hand's Agenda card never reads someone's own calendar, even granted", async () => {
    f = await setup();
    const own = await connection(composioToolkitUrl("googlecalendar"), "Google Calendar", f.owner.id);
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: own.id, scope: customScope(own.id, "read") }]);
    expect(await calendarConnection(f.db, f.org.id, f.agent.id)).toBeNull();
    const team = await connection(composioToolkitUrl("googlecalendar"), "Google Calendar 2", null);
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: team.id, scope: customScope(team.id, "read") }]);
    expect((await calendarConnection(f.db, f.org.id, f.agent.id))?.id).toBe(team.id);
  });
});
