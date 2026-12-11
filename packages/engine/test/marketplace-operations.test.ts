import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, inArray, schema } from "@talos/db";
import {
  catalogForLocale,
  installMarketplaceOperation,
  listMarketplaceCatalog,
  mySidebarView,
  NotFoundError,
  projectSlug,
  ValidationError,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** Operations in the Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-07). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub });
const PILOT = "builtin-operation-piloto-automatico";

describe("marketplace operations", () => {
  test("every member is a curated bot, one leads, and nothing needs a placeholder left unfilled", () => {
    for (const locale of ["pt-BR", "en"]) {
      const c = catalogForLocale(locale);
      expect(c.operations.length).toBeGreaterThan(0);
      for (const op of c.operations) {
        expect(op.members.filter((m) => m.lead)).toHaveLength(1);
        expect(new Set(op.members.map((m) => m.key)).size).toBe(op.members.length);
        expect(op.playbook).toContain("{roster}");
        for (const text of [op.name, op.summary, op.description, op.playbook]) {
          expect(text).not.toContain(";");
          expect(text).not.toContain("—");
        }
        for (const m of op.members) {
          expect(c.bots.some((b) => b.id === m.botId)).toBe(true);
          expect(m.key).toMatch(/^[a-z]{2,12}$/);
          for (const r of m.routines) {
            expect(r.cron.split(" ")).toHaveLength(5);
            expect(r.prompt).toContain("{project}");
          }
        }
      }
    }
  });

  test("the catalog lists operations and keeps their bots out of the Bots tab", async () => {
    f = await setup();
    const view = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id, { locale: "pt-BR" });
    const pilot = view.operations.find((o) => o.id === PILOT);
    expect(pilot?.name).toBe("Piloto Automático");
    expect(pilot?.members.every((m) => m.role.length > 0 && m.routines.every((r) => r.rule !== null))).toBe(true);
    expect(view.bots.some((b) => b.slug.startsWith("piloto-"))).toBe(false);
  });

  test("installs the whole team for a project: names, handles, lead, playbook, routines and a sidebar category", async () => {
    f = await setup();
    const res = await installMarketplaceOperation(deps(), f.owner.id, f.org.id, PILOT, {
      project: "Pokémon Survivors",
      locale: "pt-BR",
    });
    const op = catalogForLocale("pt-BR").operations.find((o) => o.id === PILOT);
    if (!op) throw new Error("no operation");
    expect(res.agents).toHaveLength(op.members.length);
    expect(res.agents.map((a) => a.handle)).toEqual(op.members.map((m) => `pokemon-survivors-${m.key}`));
    expect(res.agents[0]?.name).toBe(`Pokémon Survivors ${op.members[0]?.title}`);

    const lead = res.agents.find((a) => a.lead);
    const rows = await f.db
      .select()
      .from(schema.agents)
      .where(
        inArray(
          schema.agents.id,
          res.agents.map((a) => a.id),
        ),
      );
    for (const row of rows) expect(row.reportsToAgentId).toBe(row.id === lead?.id ? null : (lead?.id ?? null));

    // Everyone reads the playbook with the real handles.
    const playbooks = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.pinned, true)));
    for (const a of res.agents) {
      const mine = playbooks.find((p) => p.agentId === a.id && p.content.includes(`@${lead?.handle}`));
      expect(mine?.content).toContain("Pokémon Survivors");
      expect(mine?.content).not.toContain("{roster}");
    }

    // Routines start paused by default.
    const routines = await f.db.select().from(schema.routines).where(inArray(schema.routines.id, res.routineIds));
    expect(routines).toHaveLength(op.members.reduce((n, m) => n + m.routines.length, 0));
    expect(routines.every((r) => !r.active)).toBe(true);
    expect(routines.every((r) => !r.prompt.includes("{project}"))).toBe(true);

    const view = await mySidebarView(f.db, f.org.id, f.owner.id);
    const folder = view.folders.find((x) => x.id === res.folderId);
    expect(folder?.name).toBe("Pokémon Survivors");
    expect(folder?.items).toEqual(res.agents.map((a) => `a:${a.id}`));

    // A second project of the same name gets free handles, never someone else's.
    const again = await installMarketplaceOperation(deps(), f.owner.id, f.org.id, PILOT, {
      project: "Pokémon Survivors",
      startNow: true,
    });
    expect(again.agents[0]?.handle).toBe(`pokemon-survivors-${op.members[0]?.key}-2`);
    const started = await f.db.select().from(schema.routines).where(inArray(schema.routines.id, again.routineIds));
    expect(started.filter((r) => r.active).length + again.pausedRoutines).toBe(started.length);
  });

  test("refuses a nameless project and an unknown operation", async () => {
    f = await setup();
    await expect(
      installMarketplaceOperation(deps(), f.owner.id, f.org.id, PILOT, { project: "   " }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      installMarketplaceOperation(deps(), f.owner.id, f.org.id, "builtin-operation-nope", { project: "X" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  test("project slugs fit a handle and cut at a word", () => {
    expect(projectSlug("ChatDeIA")).toBe("chatdeia");
    expect(projectSlug("Uma marca com um nome bem comprido")).toBe("uma-marca-com-um");
    expect(projectSlug("!!!")).toBe("proj");
    expect(`${projectSlug("x".repeat(40))}-financeiro-2`.length).toBeLessThanOrEqual(32);
  });
});
