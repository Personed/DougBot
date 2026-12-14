import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { duplicateRoutines, memoryPlanOf, pauseDuplicateRoutines, reviewAgentMemory } from "../src";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine } from "./routine-fixtures";

/** A one-time cleanup of an agent (docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-11-27). */

let f: Fixture;
afterEach(() => f?.close());

test("the plan keeps only ids it was shown, each once", () => {
  const ids = new Set(["a", "b", "c", "d"]);
  const plan = memoryPlanOf(
    'Here: {"archive":[{"id":"a","why":"one-off"},{"id":"zz"}],"merge":[{"keep":"b","drop":["c","a"],"content":"Cliente A: caixa baixa."}],"toInstructions":[{"id":"d","rule":"Nunca publique sem ok."}],"toSkills":[{"id":"b","skill":"x"}]}',
    ids,
    4,
  );
  expect(plan).toEqual({
    reviewed: 4,
    archive: [{ id: "a", why: "one-off" }],
    merge: [{ keep: "b", drop: ["c"], content: "Cliente A: caixa baixa." }],
    toInstructions: [{ id: "d", rule: "Nunca publique sem ok." }],
    toSkills: [],
  });
  expect(memoryPlanOf("not json", ids, 4).archive).toEqual([]);
});

test("memory review: a dry run changes nothing; applied, it archives and merges, audited", async () => {
  f = await setup();
  const item = async (content: string) => {
    const [row] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "fact",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        content,
      } as never)
      .returning();
    return row?.id as string;
  };
  const stale = await item("Reunião de ontem às 15h.");
  const keep = await item("Cliente A: legendas em caixa baixa.");
  const dup = await item("Legendas do cliente A sempre em minúsculas.");
  const rule = await item("Nunca publicar sem o ok do dono.");
  const asked: string[] = [];
  const complete = async (system: string, prompt: string) => {
    asked.push(system, prompt);
    return JSON.stringify({
      archive: [{ id: stale, why: "one-off" }],
      merge: [{ keep, drop: [dup] }],
      toInstructions: [{ id: rule, rule: "Nunca publique sem o ok do dono." }],
    });
  };
  const status = async () =>
    Object.fromEntries(
      (await f.db.select().from(schema.contextItems)).map((i) => [i.id, [i.status, i.supersededBy]] as const),
    );

  const dry = await reviewAgentMemory({ db: f.db, complete }, { orgId: f.org.id, agentId: f.agent.id });
  expect(dry).toMatchObject({ reviewed: 4, applied: false });
  expect(asked[0]).toContain("Memory keeps facts");
  expect(asked[1]).toContain("Reunião de ontem");
  expect(Object.values(await status()).every(([s]) => s === "active")).toBe(true);

  const done = await reviewAgentMemory(
    { db: f.db, complete },
    { orgId: f.org.id, agentId: f.agent.id, apply: true, actorId: f.owner.id },
  );
  expect(done.applied).toBe(true);
  const after = await status();
  expect(after[stale]?.[0]).toBe("archived");
  expect(after[dup]).toEqual(["archived", keep]);
  expect(after[rule]?.[0]).toBe("archived");
  expect(after[keep]?.[0]).toBe("active");
  expect(done.toInstructions).toEqual([{ id: rule, rule: "Nunca publique sem o ok do dono." }]);
  expect((await f.db.select().from(schema.auditLog)).some((a) => a.action === "agent.memory_reviewed")).toBe(true);
});

test("duplicate routines: found by prompt, target and trigger; applied, all but the oldest are paused", async () => {
  f = await setup();
  const first = await channelRoutine(f, { name: "Ronda" });
  const second = await channelRoutine(f, { name: "Ronda (cópia)" });
  const other = await channelRoutine(f, { name: "Outra", prompt: "Outra coisa." });
  const groups = await duplicateRoutines(f.db, f.org.id, f.agent.id);
  expect(groups).toEqual([
    { keep: { id: first.id, name: "Ronda" }, pause: [{ id: second.id, name: "Ronda (cópia)" }] },
  ]);

  expect((await pauseDuplicateRoutines(f.db, { orgId: f.org.id })).applied).toBe(false);
  const active = async (id: string) =>
    (await f.db.select().from(schema.routines).where(eq(schema.routines.id, id)))[0]?.active;
  expect(await active(second.id)).toBe(true);

  expect((await pauseDuplicateRoutines(f.db, { orgId: f.org.id, apply: true })).applied).toBe(true);
  expect([await active(first.id), await active(second.id), await active(other.id)]).toEqual([true, false, true]);
});
