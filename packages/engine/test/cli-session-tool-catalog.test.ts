import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  type BrainTool,
  bridgeToolsFor,
  catalogList,
  DIRECT_TOOLS,
  DISCOVERY_TOOLS,
  describeTools,
  drainOutbox,
  invokeToolForRun,
  postPersonMessage,
  searchTools,
  unwrapToolCall,
  withToolGroup,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** Few direct tools, the rest behind `tool_call` (docs/adr/doug-0068-agent-as-cli-session.md §4). */

let f: Fixture;
afterEach(() => f?.close());

const tool = (name: string, description: string): BrainTool => ({
  name,
  description,
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
});
const ALL = [
  tool("say_now", "Say one line now."),
  tool("github_create_issue", "Create an issue in a GitHub repository. Needs the repo."),
  tool("drive_search", "Search the Drive for files."),
  tool("web_search", "Search the web."),
];

test("the catalog: direct tools and the discovery tools; search ranks names first; describe and call check names", () => {
  const listed = catalogList(ALL).map((t) => t.name);
  expect(listed).toEqual(["say_now", "web_search", "edit_instructions", "tool_search", "tool_describe", "tool_call"]);
  // The catalog by group with counts, never its names (doug-0068 addendum 2026-12-05): "# What you can do" names them.
  const grouped = [
    withToolGroup(tool("github_create_issue", "Create an issue."), "GitHub"),
    withToolGroup(tool("github_merge", "Merge a pull request."), "GitHub"),
    withToolGroup(tool("drive_search", "Search the Drive for files."), "Files (Drive)"),
    ...ALL.filter((t) => DIRECT_TOOLS.has(t.name)),
  ];
  const search = catalogList(grouped).find((t) => t.name === "tool_search")?.description ?? "";
  expect(search).toContain("Catalog: 3 tools (GitHub 2, Files (Drive) 1).");
  expect(search).not.toContain("github_create_issue");
  expect(catalogList(ALL).find((t) => t.name === "tool_search")?.description).toContain("Catalog: 2 tools (Other 2).");
  // A group's name finds its tools.
  expect(searchTools(grouped, { query: "github" }).map((t) => t.name)).toEqual(["github_create_issue", "github_merge"]);
  expect(searchTools(grouped, { query: "drive" }).map((t) => t.name)).toContain("drive_search");
  // Nothing to hide: the list as it is.
  expect(catalogList([ALL[0] as BrainTool]).map((t) => t.name)).toEqual(["say_now", "edit_instructions"]);

  const found = searchTools(ALL, { query: "search drive files" });
  expect(found[0]).toMatchObject({ name: "drive_search", inputSchema: expect.any(Object) });
  expect(found.map((t) => t.name)).toContain("web_search");
  expect(searchTools(ALL, { queries: ["tool_call"] })).toEqual([]);

  // Visual/browser tools stay direct and Portuguese queries resolve English catalog tools via synonyms.
  for (const name of [
    "image_search",
    "browser_open",
    "browser_do",
    "browser_read",
    "browser_screenshot",
    "web_task",
    "person_browser_read",
    "person_browser_do",
  ]) {
    expect(DIRECT_TOOLS.has(name)).toBe(true);
  }
  const extraCatalog = [
    ...ALL,
    tool("image_search", "Find web pictures (photos, illustrations, logos)."),
    tool("browser_screenshot", "Take a screenshot of the current browser page."),
  ];
  expect(searchTools(extraCatalog, { query: "buscar imagem" }).map((t) => t.name)).toContain("image_search");
  expect(searchTools(extraCatalog, { query: "subir arquivo" }).map((t) => t.name)).toContain("drive_search");
  expect(searchTools(extraCatalog, { query: "captura tela navegador" }).map((t) => t.name)).toContain(
    "browser_screenshot",
  );

  expect(describeTools(ALL, { names: ["web_search", "nope"] })).toEqual([
    { name: "web_search", description: "Search the web.", inputSchema: expect.any(Object) },
    { name: "nope", error: "Not a tool of this run. Use tool_search." },
  ]);
  expect(unwrapToolCall({ name: "web_search", arguments: { q: "x" } })).toEqual({
    ok: true,
    name: "web_search",
    input: { q: "x" },
  });
  expect(unwrapToolCall({ name: "tool_call" }).ok).toBe(false);
  expect(unwrapToolCall({ name: "web_search", arguments: [1] }).ok).toBe(false);
});

test("on: the bridge lists the catalog; tool_call runs the inner tool through the gateway, recorded as that tool", async () => {
  f = await setup({ artifactTools: true, chatTools: true });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const id = { orgId: f.org.id, agentId: f.agent.id, runId: run.id, machineId: "" };
  const deps = { db: f.db, pubsub: f.pubsub, tools: f.tools };

  const every = await bridgeToolsFor(deps, id);
  await f.db.update(schema.agents).set({ cliSession: true }).where(eq(schema.agents.id, f.agent.id));
  const listed = await bridgeToolsFor(deps, id);
  expect(listed.length).toBeLessThan(every.length);
  for (const t of listed) expect(DIRECT_TOOLS.has(t.name) || DISCOVERY_TOOLS.has(t.name) || t.upFront).toBeTruthy();
  expect(listed.length).toBeLessThanOrEqual(25);
  // Delivery up front (doug-0068 addendum 2026-12-01): upload_file is listed whenever the run has it.
  if (every.some((t) => t.name === "upload_file")) expect(listed.map((t) => t.name)).toContain("upload_file");

  const search = await invokeToolForRun(deps, id, { id: "s1", name: "tool_search", input: { query: "artifact" } });
  expect(search.result.isError).toBeFalsy();
  expect(JSON.parse(search.result.content).map((t: { name: string }) => t.name)).toContain("create_artifact");

  const made = await invokeToolForRun(deps, id, {
    id: "c1",
    name: "tool_call",
    input: { name: "create_artifact", arguments: { title: "Notas", kind: "document", markdown: "# Oi" } },
  });
  expect(made.result.isError).toBeFalsy();
  expect(await f.db.select().from(schema.artifacts)).toHaveLength(1);
  const steps = (await f.db.select().from(schema.agentRunSteps)).filter((s) => s.kind === "tool_result");
  expect(steps.map((s) => (s.data as { name: string }).name)).toContain("create_artifact");

  const loop = await invokeToolForRun(deps, id, { id: "c2", name: "tool_call", input: { name: "tool_call" } });
  expect(loop).toMatchObject({ result: { isError: true }, code: "tool.invalid_input" });
});
