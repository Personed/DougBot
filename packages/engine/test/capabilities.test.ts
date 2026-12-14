import { afterEach, expect, test } from "bun:test";
import type { ModelRequest } from "@talos/providers";
import { systemText } from "@talos/providers";
import {
  CAPABILITIES_LIMIT,
  COMPUTER_TOOLS_NOTE,
  describeCapabilities,
  drainOutbox,
  forComputerBrain,
  GITHUB_GUIDANCE,
  grantScopes,
  postPersonMessage,
  setAgentScopes,
  summarizeGrants,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

let f: Fixture;
afterEach(async () => {
  // Some tests don't set up a database: close each one once.
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

test("capabilities come from the granted tools, grouped, with what needs approval", () => {
  const text = describeCapabilities([
    { name: "create_artifact", description: "Save a file people can open. More text.", scope: "drive:write" },
    { name: "read_artifact", description: "Read an artifact.", scope: "drive:read" },
    { name: "github_merge_pr", description: "Merge a pull request.", scope: "github:pr.merge" },
    { name: "ask_user", description: "Ask the person.", scope: "" },
  ]);
  expect(text).toContain("You can:");
  // Names only: each tool's description is already in its schema (ADR 0043).
  expect(text).toContain("- Files (Drive): `create_artifact`, `read_artifact`");
  expect(text).not.toContain("Save a file people can open");
  expect(text).toContain("- GitHub: `github_merge_pr`");
  expect(text).toContain("Download PDF");
  expect(text).toContain("Need a person's approval (you ask, someone approves in the chat): `github_merge_pr`.");
  expect(text).toContain("write there what you found and why");
  expect(text).toContain("suggest who can");
  const none = describeCapabilities([]);
  expect(none).toContain("You only write messages in this chat");
  expect(none).not.toContain("Download PDF");
});

test("workspace tools are told as real capabilities, in full and compact prompts", () => {
  const tools = [
    { name: "take_screenshot", description: "Capture a URL.", scope: "browser:use" },
    { name: "execute_bash", description: "Run shell.", scope: "sandbox:run" },
    { name: "read_file", description: "Read a workspace file.", scope: "sandbox:run" },
    { name: "write_file", description: "Write a workspace file.", scope: "sandbox:run" },
  ];
  const full = describeCapabilities(tools);
  expect(full).toContain("`take_screenshot(url)`");
  expect(full).toContain("`execute_bash(command)`");
  expect(full).toContain("`read_file`/`write_file`");
  expect(full).toContain("never refuse screenshots, page inspection or file work as impossible");
  const compact = describeCapabilities(tools, [], false, { compact: true });
  expect(compact).toContain("take_screenshot(url), execute_bash(command), read_file/write_file");
  expect(compact).toContain("never refuse screenshots, page inspection or file work as impossible");
});

test("a CLI session's text: the same rules in fewer words, only the tools behind its search, big apps counted", () => {
  const tools = [
    { name: "ask_user", description: "Ask the person.", scope: "" },
    { name: "web_search", description: "Search the web.", scope: "" },
    { name: "create_artifact", description: "Save a file.", scope: "drive:write" },
    { name: "share_artifact", description: "Bring a file.", scope: "drive:read" },
    { name: "file_artifacts", description: "File files.", scope: "drive:write" },
    { name: "schedule_reminder", description: "Remind.", scope: "schedule:write" },
    { name: "update_routine", description: "Change a routine.", scope: "schedule:write" },
    { name: "github_merge_pr", description: "Merge a pull request.", scope: "github:pr.merge" },
    ...Array.from({ length: 13 }, (_, i) => ({
      name: `asana_tool_${i}`,
      description: "An Asana tool.",
      scope: "custom:a:read",
      connectionId: "a",
      connectorLabel: "Asana",
    })),
  ];
  const full = describeCapabilities(tools);
  const compact = describeCapabilities(tools, [], false, { compact: true });
  expect(compact.length).toBeLessThan(full.length * 0.8);
  // The tools its CLI lists by name with their descriptions aren't named again; the rest are, unquoted.
  expect(compact).toContain("besides the tools listed to you (these through tool_search and tool_call)");
  expect(compact).not.toContain("web_search");
  expect(compact).not.toContain("Conversation");
  expect(compact).toContain("- Files (Drive): file_artifacts, share_artifact");
  expect(compact).toContain('- Asana: 13 tools (tool_search "Asana" lists them)');
  // Each rule of the long text is still said.
  for (const rule of [
    "list_routines + update_routine",
    "never say it can't",
    "list_artifacts + share_artifact",
    "Download PDF",
    "Need a person's approval (you ask, someone approves in the chat): github_merge_pr.",
    "write there what you found and why",
    "suggest who can",
  ])
    expect(compact).toContain(rule);
  expect(compact).not.toContain("## Your means");
});

test("## Your means comes last, after what needs a person and the connectors not usable yet", () => {
  const text = describeCapabilities(
    [
      { name: "web_search", description: "Search the web.", scope: "" },
      { name: "github_merge_pr", description: "Merge a pull request.", scope: "github:pr.merge" },
    ],
    [{ label: "Linear", reason: "nobody connected it" }],
  );
  const means = text.indexOf("## Your means");
  expect(means).toBeGreaterThan(text.indexOf("Need a person's approval"));
  expect(means).toBeGreaterThan(text.indexOf("- Linear: nobody connected it"));
  expect(text.slice(means)).toStartWith("## Your means\n- the web: `web_search`");
  // Only the limit line follows it.
  expect(text.slice(means).split("\n").slice(2)).toEqual([CAPABILITIES_LIMIT]);
});

test("a computer brain's prompt: its own tools are allowed and the limit line counts them", () => {
  const text = describeCapabilities([{ name: "read_artifact", description: "Read an artifact.", scope: "drive:read" }]);
  expect(text).toContain("Beyond this, you can't.");
  expect(text).not.toContain(COMPUTER_TOOLS_NOTE);
  const computer = forComputerBrain(`# Org\n\n${text}`);
  expect(computer).not.toContain("Beyond this, you can't.");
  expect(computer).toContain("Beyond this list and your computer's own tools, you can't.");
  expect(computer).toContain("Use them freely to read and investigate; that needs no approval.");
  expect(computer.startsWith("# Org")).toBe(true);
});

const promptOf = (req: ModelRequest | undefined) => systemText(req?.system ?? "");

test("the run's prompt lists exactly what the agent was granted", async () => {
  const gh = fakeGithub();
  f = await setup({ artifactTools: true, toolSources: [gh.source], reply: () => ({ chunks: ["ok"] }) });
  const ask = () =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev o que você faz?",
    });

  await ask();
  await drainOutbox(f.db, f.handlers);
  let prompt = promptOf(f.provider.calls.at(-1)?.request);
  expect(prompt).toContain("`create_artifact`"); // a default scope
  expect(prompt).not.toContain("github_");

  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  await ask();
  await drainOutbox(f.db, f.handlers);
  prompt = promptOf(f.provider.calls.at(-1)?.request);
  expect(prompt).toContain("`github_merge_pr`");
  expect(prompt).toMatch(/Need a person's approval[^\n]*`github_merge_pr`/);

  await setAgentScopes(f.db, f.owner.id, f.org.id, f.agent.id, []);
  await ask();
  await drainOutbox(f.db, f.handlers);
  prompt = promptOf(f.provider.calls.at(-1)?.request);
  expect(prompt).toContain("You only write messages in this chat");
  expect(prompt).not.toContain("`create_artifact`");
});

test("summarizeGrants: built-ins by group, connections by name, '*' with every connection, denials name nothing", () => {
  const row = (scope: string, connectionLabel: string | null = null) => ({ scope, connectionLabel });
  expect(summarizeGrants([row("issues:write"), row("connector:*", "Sentry"), row("tool:x", "Linear")], [])).toBe(
    "Issues, Sentry, Linear",
  );
  expect(summarizeGrants([row("*")], ["Sentry", "GitHub"])).toBe("every tool of the organization (Sentry, GitHub)");
  expect(summarizeGrants([row("deny:sentry_list_issues", "Sentry")], ["Sentry"])).toBe("conversation only");
  expect(summarizeGrants([], [])).toBe("conversation only");
});

test("GitHub work goes through the connector and the git proxy, never the person's own gh sign-in", () => {
  expect(GITHUB_GUIDANCE).toContain("Never sign the person in to gh (gh auth login)");
  expect(GITHUB_GUIDANCE).toContain("reconnect GitHub in Connectors");
  // Said to an agent with GitHub (git through our proxy, or the connector's tools), not to one without.
  for (const [name, scope] of [
    ["git_clone", "github:git.read"],
    ["github_issue_write", "github:issues.write"],
  ] as const) {
    expect(describeCapabilities([{ name, description: "x", scope }])).toContain(GITHUB_GUIDANCE);
  }
  expect(describeCapabilities([{ name: "run_code", description: "x", scope: "sandbox:run" }])).not.toContain(
    GITHUB_GUIDANCE,
  );
});

test("an agent that can ask for a signature is told to ask on its own once the file is ready (doug-0171)", () => {
  const sign = { name: "request_signature", description: "Ask the person to sign a file.", scope: "" };
  const full = describeCapabilities([sign]);
  expect(full).toContain(
    '- A file you made or changed that the person signs (contract, agreement, term, form): once it\'s ready, ask for their signature yourself with `request_signature`, unasked; never end on "now just sign it" or "print and sign".',
  );
  // Said once: not again among the cards that ask.
  expect(full).not.toContain("signature on a file");
  const compact = describeCapabilities([sign], [], false, { compact: true });
  expect(compact).toContain("ask for their signature yourself with request_signature, unasked");
  const without = describeCapabilities([{ name: "web_search", description: "Search the web.", scope: "" }]);
  expect(without).not.toContain("signature");
});
