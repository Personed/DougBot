import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { schema } from "@talos/db";
import {
  addRunStep,
  agentSkillList,
  applyDraftChoices,
  ConflictError,
  createChannel,
  draftRunSkill,
  draftWorkflowFromRun,
  ForbiddenError,
  getSkill,
  getSkillFile,
  insertMessage,
  joinChannel,
  recordToolCall,
  renderRunSkillBody,
  saveRunSkill,
  saveSkill,
  slugifySkillName,
  suggestSkillName,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

setDefaultTimeout(30_000);

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const deps = () => {
  if (!f) throw new Error("missing fixture");
  return { db: f.db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub };
};

const callStep = (
  seq: number,
  toolUseId: string,
  name: string,
  input: Record<string, unknown>,
  extra = {},
): { seq: number; kind: "tool_call"; data: Record<string, unknown> } => ({
  seq,
  kind: "tool_call",
  data: { toolUseId, name, input, ...extra },
});

const resultStep = (
  seq: number,
  toolUseId: string,
  name: string,
  content: string,
  options: { isError?: boolean; data?: Record<string, unknown> } = {},
): { seq: number; kind: "tool_result"; data: Record<string, unknown> } => ({
  seq,
  kind: "tool_result",
  data: {
    toolUseId,
    name,
    isError: options.isError === true,
    content,
    ...(options.data ? { data: options.data } : {}),
  },
});

async function seedRun(
  channelId: string,
  userId: string,
  triggerBody: string,
  steps: Array<{ kind: "tool_call" | "tool_result"; data: Record<string, unknown> }>,
) {
  if (!f) throw new Error("missing fixture");
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId },
    body: triggerBody,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("expected run");
  for (const s of steps) {
    await addRunStep(f.db, run, s.kind, s.data);
  }
  return run;
}

describe("run-skill-draft (pure)", () => {
  test("drops plumbing noise and collapses failed retries into the succeeding attempt", () => {
    const draft = draftWorkflowFromRun({
      runId: "r-1",
      agentId: "a-1",
      triggerText: 'Check Linear issue for "billing timeout"',
      steps: [
        callStep(1, "t1", "react", { emoji: "eyes" }),
        callStep(2, "t2", "COMPOSIO_SEARCH_TOOLS", { query: "linear" }),
        callStep(3, "t3", "permission_prompt", { request_id: "req_1" }),
        callStep(4, "t4", "LINEAR_LIST_ISSUES", { query: "billing timeout" }),
        resultStep(5, "t4", "LINEAR_LIST_ISSUES", "temporary 503", { isError: true }),
        callStep(6, "t5", "LINEAR_LIST_ISSUES", { query: "billing timeout" }),
        resultStep(7, "t5", "LINEAR_LIST_ISSUES", JSON.stringify({ issue: { id: "LIN-42" } })),
        callStep(8, "t6", "SLACK_SEND_MESSAGE", { channel: "#ops", text: "Issue LIN-42 ready" }),
        resultStep(9, "t6", "SLACK_SEND_MESSAGE", JSON.stringify({ ok: true })),
        callStep(10, "t7", "SLACK_SEND_MESSAGE", { channel: "#ops", text: "trailing fail" }),
        resultStep(11, "t7", "SLACK_SEND_MESSAGE", "rate limited", { isError: true }),
      ],
    });

    expect(draft.worthy).toBe(true);
    expect(draft.steps).toHaveLength(2);
    expect(draft.steps[0]).toMatchObject({
      id: "s1",
      kind: "app",
      app: "linear",
      appLabel: "Linear",
      read: true,
      tries: 2,
      input: { query: { $arg: "text" } },
    });
    expect(draft.steps[1]).toMatchObject({
      id: "s2",
      kind: "app",
      app: "slack",
      read: false,
      dependsOn: [],
    });
    expect(draft.inputs).toEqual([{ name: "text", label: "Text", example: "billing timeout", kind: "text" }]);
  });

  test("extracts typed values into JSON and quote-aware shell args without mutating single quotes or commands", () => {
    const draft = draftWorkflowFromRun({
      runId: "r-2",
      agentId: "a-1",
      triggerText:
        "Deploy acme/api from https://acme.dev/hook. with file ./deploy.yml and notify ops@acme.dev on 2026-12-01",
      steps: [
        callStep(1, "t1", "bash", {
          command:
            "curl -X POST https://acme.dev/hook -F file=./deploy.yml -d 'https://acme.dev/hook' && echo acme/api",
        }),
        resultStep(2, "t1", "bash", "ok"),
        callStep(3, "t2", "gmail_send_email", {
          to: "ops@acme.dev",
          subject: "Deployed acme/api on 2026-12-01",
        }),
        resultStep(4, "t2", "gmail_send_email", JSON.stringify({ id: "msg_1" })),
      ],
    });

    const cmd = draft.steps[0]?.command ?? "";
    expect(cmd).toContain('"$DOUG_ARG_URL"');
    expect(cmd).toContain('file="$DOUG_ARG_FILE"');
    expect(cmd).toContain("'$DOUG_ARG_URL'".replace("$DOUG_ARG_URL", "https://acme.dev/hook"));
    expect(cmd).toContain('echo "$DOUG_ARG_REPO"');
    expect(cmd.startsWith("curl ")).toBe(true);

    expect(draft.steps[1]?.input).toEqual({
      to: { $arg: "email" },
      subject: "Deployed {{repo}} on {{date}}",
    });
    expect(draft.inputs.map((i) => i.name)).toEqual(["url", "file", "repo", "email", "date"]);
  });

  test("pipes previous step scalar outputs into downstream step inputs", () => {
    const draft = draftWorkflowFromRun({
      runId: "r-pipe",
      agentId: "a-1",
      triggerText: "Create ticket and announce",
      steps: [
        callStep(1, "t1", "github__create_issue", { title: "Bug", repo: "acme/app" }),
        resultStep(
          2,
          "t1",
          "github__create_issue",
          JSON.stringify({ html_url: "https://github.com/acme/app/issues/99" }),
        ),
        callStep(3, "t2", "slack__post_message", { channel: "#dev", url: "https://github.com/acme/app/issues/99" }),
        resultStep(4, "t2", "slack__post_message", "sent"),
      ],
    });

    expect(draft.steps[1]?.dependsOn).toEqual(["s1"]);
    expect(draft.steps[1]?.input).toEqual({
      channel: "#dev",
      url: { $step: "s1", path: "html_url" },
    });
  });

  test("scrubs secrets and ephemeral temp paths by converting them into safe AI instruction steps", () => {
    const draft = draftWorkflowFromRun({
      runId: "r-sec",
      agentId: "a-1",
      triggerText: "Run sync",
      steps: [
        callStep(1, "t1", "bash", {
          command: "curl -H 'Authorization: Bearer sk-live-secret-token-123456789' https://api.acme.dev/v1",
        }),
        resultStep(2, "t1", "bash", "200 OK"),
        callStep(3, "t2", "bash", {
          command: "python3 /tmp/tmp.Abc123/run.py --out report.csv",
        }),
        resultStep(4, "t2", "bash", "done"),
      ],
    });

    expect(draft.steps[0]).toMatchObject({ kind: "ai", deterministic: false });
    expect(draft.steps[0]?.command).toBeUndefined();
    expect(JSON.stringify(draft)).not.toContain("sk-live-secret-token-123456789");
    expect(draft.steps[1]).toMatchObject({ kind: "ai", deterministic: false });
    expect(draft.steps[1]?.command).toBeUndefined();
    const md = renderRunSkillBody("sync", draft.suggestedDescription, {
      version: 1,
      steps: draft.steps,
      inputs: draft.inputs,
    });
    expect(md).not.toContain("sk-live-secret-token-123456789");
  });

  test("keeps ask_agent consultation and tell_agent delegation modes separate (PR #7425)", () => {
    const draft = draftWorkflowFromRun({
      runId: "r-del",
      agentId: "a-1",
      triggerText: "Check deploy with infra and hand off docs",
      steps: [
        callStep(1, "t1", "ask_agent", { agent: "infra", question: "Is staging green?" }),
        resultStep(2, "t1", "ask_agent", "Yes, staging is green"),
        callStep(3, "t2", "tell_agent", { agent: "infra", message: "Tag release v2" }),
        resultStep(4, "t2", "tell_agent", "Handed off"),
      ],
    });

    expect(draft.steps).toHaveLength(2);
    expect(draft.steps[0]).toMatchObject({ kind: "delegate", consult: true, read: true });
    expect(draft.steps[1]).toMatchObject({ kind: "delegate", consult: false, read: false });
  });

  test("applies simultaneous variable swap renames without clobbering and rejects duplicates and skipped dependencies (PR #7378)", () => {
    const draft = draftWorkflowFromRun({
      runId: "r-swap",
      agentId: "a-1",
      triggerText: "Send https://a.dev to bob@acme.dev",
      steps: [
        callStep(1, "t1", "bash", { command: 'curl "$DOUG_ARG_URL" --to "$DOUG_ARG_EMAIL"' }),
        resultStep(2, "t1", "bash", JSON.stringify({ receiptId: "rcpt_991122" })),
        callStep(3, "t2", "gmail_send_email", {
          to: "bob@acme.dev",
          link: "https://a.dev",
          note: "Check https://a.dev receipt rcpt_991122",
          receipt: "rcpt_991122",
        }),
        resultStep(4, "t2", "gmail_send_email", "sent"),
      ],
    });

    // Note: command in step 1 uses the actual extracted url & email strings
    const draftReal = draftWorkflowFromRun({
      runId: "r-swap-2",
      agentId: "a-1",
      triggerText: "Send https://a.dev to bob@acme.dev",
      steps: [
        callStep(1, "t1", "bash", { command: "curl https://a.dev --to bob@acme.dev" }),
        resultStep(2, "t1", "bash", JSON.stringify({ receiptId: "rcpt_991122" })),
        callStep(3, "t2", "gmail_send_email", {
          to: "bob@acme.dev",
          link: "https://a.dev",
          receipt: "rcpt_991122",
        }),
        resultStep(4, "t2", "gmail_send_email", "sent"),
      ],
    });

    const swapped = applyDraftChoices(draftReal, {
      inputs: {
        url: { name: "email" },
        email: { name: "url" },
      },
      extraInputs: [{ name: "env", example: "prod" }],
    });
    expect(swapped.inputs.map((i) => i.name)).toEqual(["email", "url", "env"]);
    expect(swapped.steps[0]?.command).toBe('curl "$DOUG_ARG_EMAIL" --to "$DOUG_ARG_URL"');
    expect(swapped.steps[1]?.input).toEqual({
      to: { $arg: "url" },
      link: { $arg: "email" },
      receipt: { $step: "s1", path: "receiptId" },
    });

    expect(() =>
      applyDraftChoices(draftReal, {
        inputs: { url: { name: "target" }, email: { name: "target" } },
      }),
    ).toThrow(ValidationError);

    expect(() => applyDraftChoices(draftReal, { skip: ["s1"] })).toThrow(ValidationError);
    expect(draft.steps.length).toBeGreaterThan(0);
  });

  test("slugifies and deduplicates suggested skill names", () => {
    expect(slugifySkillName("Revisão de Fatura!! 2026")).toBe("revisao-de-fatura-2026");
    const step = {
      id: "s1",
      kind: "app" as const,
      summary: "Linear: create issue",
      read: false,
      deterministic: true,
      dependsOn: [],
    };
    expect(suggestSkillName("Create weekly bug report", [step], new Set())).toBe("create-weekly-bug-report");
    expect(suggestSkillName("Create weekly bug report", [step], new Set(["create-weekly-bug-report"]))).toBe(
      "create-weekly-bug-report-2",
    );
  });
});

describe("run-skill service (PGlite)", () => {
  test("drafts and saves a run as a manual skill with workflow.json, enabling it on the originating agent", async () => {
    f = await setup();
    const run = await seedRun(f.general.id, f.owner.id, 'Sync "Q4 launch" to Linear', [
      callStep(1, "tu_1", "LINEAR_LIST_ISSUES", { query: "Q4 launch" }),
      resultStep(2, "tu_1", "LINEAR_LIST_ISSUES", JSON.stringify({ issueId: "ISS-77" })),
      callStep(3, "tu_2", "SLACK_SEND_MESSAGE", { channel: "#releases", text: "Synced Q4 launch (ISS-77)" }),
      resultStep(4, "tu_2", "SLACK_SEND_MESSAGE", JSON.stringify({ ts: "1700.1" })),
    ]);

    const draft = await draftRunSkill(f.db, f.owner.id, f.org.id, run.id);
    expect(draft.steps).toHaveLength(2);
    expect(draft.inputs.some((i) => i.example === "Q4 launch")).toBe(true);

    const saved = await saveRunSkill(deps(), f.owner.id, f.org.id, run.id, {
      name: "q4-launch-sync",
      extraInputs: [{ name: "quarter", example: "Q4" }],
    });
    expect(saved.name).toBe("q4-launch-sync");
    expect(saved.source).toBe("manual");
    expect(saved.ownerUserId).toBeNull();
    expect(saved.metadata).toMatchObject({
      workflow: true,
      tags: ["workflow"],
      fromRunId: run.id,
      fromAgentId: f.agent.id,
    });
    expect(saved.files.map((file) => file.path)).toContain("workflow.json");

    const file = await getSkillFile(deps(), f.owner.id, f.org.id, saved.id, "workflow.json");
    const parsed = JSON.parse(file.content) as { version: number; steps: unknown[]; inputs: { name: string }[] };
    expect(parsed.version).toBe(1);
    expect(parsed.steps).toHaveLength(2);
    expect(parsed.inputs.some((i) => i.name === "quarter")).toBe(true);

    const agentSkills = await agentSkillList(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(agentSkills.find((s) => s.id === saved.id)?.enabled).toBe(true);

    // Second save from same runId updates version cleanly instead of raising conflict
    const draftAfter = await draftRunSkill(f.db, f.owner.id, f.org.id, run.id);
    expect(draftAfter.existingSkill).toMatchObject({ id: saved.id, name: "q4-launch-sync", version: 1 });
    const updated = await saveRunSkill(deps(), f.owner.id, f.org.id, run.id, { name: "q4-launch-sync" });
    expect(updated.version).toBe(2);
  });

  test("rejects channel outsiders and filters other members' personal tool calls", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "walter");
    await joinChannel(f.db, member.id, f.org.id, f.general.id);
    const outsider = await addMember(f.db, f.org.id, "member", "nina");
    const secretRoom = await createChannel(f.db, f.owner.id, f.org.id, {
      name: "secret-ops",
      visibility: "private",
    });

    const run = await seedRun(secretRoom.id, f.owner.id, "Deploy release", [
      callStep(
        1,
        "tu_priv",
        "gmail_send_email",
        { to: "ceo@acme.dev", body: "Private token info" },
        {
          personal: true,
          personalOf: f.owner.id,
        },
      ),
      resultStep(2, "tu_priv", "gmail_send_email", "sent"),
      callStep(3, "tu_team", "SLACK_SEND_MESSAGE", { channel: "#ops", text: "Deployed" }),
      resultStep(4, "tu_team", "SLACK_SEND_MESSAGE", "ok"),
    ]);

    await recordToolCall(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: secretRoom.id,
      authority: null,
      tool: "gmail_send_email",
      kind: "external",
      connector: "Gmail",
      input: { to: "ceo@acme.dev" },
      outcome: "done",
      personalOf: f.owner.id,
    });

    // Outsider outside private channel cannot draft
    await expect(draftRunSkill(f.db, outsider.id, f.org.id, run.id)).rejects.toBeInstanceOf(ForbiddenError);

    // Even a member invited to a general run must never see another person's personal connector call
    const pubRun = await seedRun(f.general.id, member.id, "Public task", [
      callStep(
        1,
        "tu_p2",
        "gmail_send_email",
        { to: "secret-person@acme.dev" },
        {
          personal: true,
          personalOf: f.owner.id,
        },
      ),
      resultStep(2, "tu_p2", "gmail_send_email", "sent"),
      callStep(3, "tu_ok", "github__create_issue", { title: "Public issue" }),
      resultStep(4, "tu_ok", "github__create_issue", JSON.stringify({ number: 10 })),
    ]);

    const visibleDraft = await draftRunSkill(f.db, member.id, f.org.id, pubRun.id);
    expect(visibleDraft.steps).toHaveLength(1);
    expect(visibleDraft.steps[0]?.tool).toBe("github__create_issue");
    expect(JSON.stringify(visibleDraft)).not.toContain("secret-person@acme.dev");
  });

  test("enforces personal scope for non-managers and rejects collisions with unrelated skills", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "walter");
    await joinChannel(f.db, member.id, f.org.id, f.general.id);

    await saveSkill(deps(), f.owner.id, f.org.id, {
      name: "taken-skill",
      description: "Existing team skill",
      body: "# existing",
      metadata: {},
      source: "manual",
    });

    const run = await seedRun(f.general.id, member.id, "Automate check", [
      callStep(1, "t1", "LINEAR_LIST_ISSUES", { team: "ENG" }),
      resultStep(2, "t1", "LINEAR_LIST_ISSUES", "ok"),
    ]);

    await expect(saveRunSkill(deps(), member.id, f.org.id, run.id, { personal: false })).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const personalSaved = await saveRunSkill(deps(), member.id, f.org.id, run.id, { name: "walter-check" });
    expect(personalSaved.ownerUserId).toBe(member.id);
    expect((await getSkill(f.db, member.id, f.org.id, personalSaved.id)).name).toBe("walter-check");

    await expect(saveRunSkill(deps(), f.owner.id, f.org.id, run.id, { name: "taken-skill" })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  test("rejects runs with no reusable steps", async () => {
    f = await setup();
    const run = await seedRun(f.general.id, f.owner.id, "Just react", [
      callStep(1, "t1", "react", { emoji: "thumbsup" }),
      resultStep(2, "t1", "react", "ok"),
    ]);
    await expect(draftRunSkill(f.db, f.owner.id, f.org.id, run.id)).rejects.toBeInstanceOf(ValidationError);
  });
});
