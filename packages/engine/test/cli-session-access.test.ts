import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { approvalsLevelOf, cliApprovalsLevel } from "../src";
import { type Fixture, setup } from "./fixtures";

/** A CLI session's access, mapped onto the one approvals level every check reads (doug-0068 §10). */

let f: Fixture;
afterEach(() => f?.close());

test("the access a CLI session gives: ask asks everything, workspace never goes unasked, full keeps the agent's level", () => {
  expect(cliApprovalsLevel("never", true, "ask")).toBe("always");
  expect(cliApprovalsLevel("never", true, "workspace")).toBe("risky");
  expect(cliApprovalsLevel("always", true, "workspace")).toBe("always");
  expect(cliApprovalsLevel("never", true, "full")).toBe("never");
  // Off: the level as it is, whatever the access says.
  expect(cliApprovalsLevel("never", false, "ask")).toBe("never");
});

test("approvalsLevelOf, read by the Tool Gateway and the computer turn, follows the access only while the switch is on", async () => {
  f = await setup();
  const set = (v: Partial<typeof schema.agents.$inferInsert>) =>
    f.db.update(schema.agents).set(v).where(eq(schema.agents.id, f.agent.id));
  await set({ approvalsLevel: "never", cliAccess: "ask" });
  expect(await approvalsLevelOf(f.db, f.org.id, f.agent.id)).toBe("never");
  await set({ cliSession: true });
  expect(await approvalsLevelOf(f.db, f.org.id, f.agent.id)).toBe("always");
  await set({ cliAccess: "workspace" });
  expect(await approvalsLevelOf(f.db, f.org.id, f.agent.id)).toBe("risky");
});
