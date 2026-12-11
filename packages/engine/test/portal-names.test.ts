import { afterEach, expect, test } from "bun:test";
import { createFakeApprovalPortal } from "@talos/adapters";
import { makePortalBoard, PORTAL_NAMES_BLOCK, portalClientNaming, portalNamesBlock, portalOverview } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

test("agents read the two names only where the board is used; a made client or project shows while empty", async () => {
  f = await setup();
  const orgId = f.org.id;
  expect(await portalNamesBlock(f.db, orgId)).toBe("");
  const known = ["lancamento"];
  const a = await makePortalBoard(f.db, orgId, { name: "Lançamento", as: "project", known }, f.owner.id);
  const b = await makePortalBoard(f.db, orgId, { name: "Lançamento", as: "client", known }, f.owner.id);
  expect([a.client, b.client]).toEqual(["lancamento-2", "lancamento-3"]);
  expect(await portalNamesBlock(f.db, orgId)).toBe(PORTAL_NAMES_BLOCK);
  const { made, modes } = await portalClientNaming(f.db, orgId);
  expect(made.get("lancamento-2")).toBe("project");
  expect([modes.get("lancamento-2"), modes.get("lancamento-3")]).toEqual(["production", undefined]);
  const clients = await portalOverview(createFakeApprovalPortal({}), undefined, made.keys());
  expect(clients.map((c) => c.client).sort()).toEqual(["lancamento-2", "lancamento-3"]);
});
