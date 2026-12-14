import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  agentView,
  createAgent,
  DEFAULT_BUSY_MESSAGE_MODE,
  effectiveBusyMessageMode,
  ForbiddenError,
  getOrgSettings,
  setWorkspaceBusyMessageMode,
  updateAgent,
  ValidationError,
  workspaceBusyMessageMode,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** Busy-message mode configuration (docs/adr/doug-0091-steer-like-lab.md). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

describe("busyMessageMode", () => {
  test("defaults to steer at workspace and agent level", async () => {
    f = await setup();
    expect(await workspaceBusyMessageMode(f.db, f.org.id)).toBe(DEFAULT_BUSY_MESSAGE_MODE);
    expect(await workspaceBusyMessageMode(f.db, f.org.id)).toBe("steer");
    expect(await effectiveBusyMessageMode(f.db, f.org.id, f.agent.id)).toBe("steer");
    expect(agentView(f.agent).busyMessageMode).toBeNull();
    const settings = await getOrgSettings(f.db, f.owner.id, f.org.id);
    expect(settings.busyMessageMode).toBe("steer");
  });

  test("workspace switch changes effective mode and writes an audit row", async () => {
    f = await setup();
    const res = await setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "queue");
    expect(res).toEqual({ mode: "queue" });
    expect(await workspaceBusyMessageMode(f.db, f.org.id)).toBe("queue");
    expect(await effectiveBusyMessageMode(f.db, f.org.id, f.agent.id)).toBe("queue");
    expect((await getOrgSettings(f.db, f.owner.id, f.org.id)).busyMessageMode).toBe("queue");

    const rows = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "organization.busy_message_mode"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.details).toEqual({ busyMessageMode: "queue" });
  });

  test("per-agent override wins in both directions and null inherits workspace again", async () => {
    f = await setup();
    // Override "queue" over workspace "steer"
    let updated = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { busyMessageMode: "queue" });
    expect(agentView(updated).busyMessageMode).toBe("queue");
    expect(await effectiveBusyMessageMode(f.db, f.org.id, f.agent.id)).toBe("queue");

    // Flip workspace to "queue", override agent to "steer"
    await setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "queue");
    updated = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { busyMessageMode: "steer" });
    expect(agentView(updated).busyMessageMode).toBe("steer");
    expect(await effectiveBusyMessageMode(f.db, f.org.id, f.agent.id)).toBe("steer");

    // Clear override with null -> inherits workspace ("queue")
    updated = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { busyMessageMode: null });
    expect(agentView(updated).busyMessageMode).toBeNull();
    expect(await effectiveBusyMessageMode(f.db, f.org.id, f.agent.id)).toBe("queue");

    // Change workspace back to "steer" -> agent inherits "steer"
    await setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "steer");
    expect(await effectiveBusyMessageMode(f.db, f.org.id, f.agent.id)).toBe("steer");
  });

  test("enforces permissions and validates allowed values", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Member");

    await expect(setWorkspaceBusyMessageMode(f.db, member.id, f.org.id, "queue")).rejects.toThrow(ForbiddenError);
    await expect(updateAgent(f.db, member.id, f.org.id, f.agent.id, { busyMessageMode: "queue" })).rejects.toThrow(
      ForbiddenError,
    );

    await expect(setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "invalid" as "steer")).rejects.toThrow(
      ValidationError,
    );
    await expect(
      updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { busyMessageMode: "invalid" as "steer" }),
    ).rejects.toThrow(ValidationError);

    // Creation with override works for an admin
    const created = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Queued Bot", handle: "queuedbot", busyMessageMode: "queue" },
      { model: "auto" },
    );
    expect(agentView(created).busyMessageMode).toBe("queue");
    expect(await effectiveBusyMessageMode(f.db, f.org.id, created.id)).toBe("queue");
  });
});
