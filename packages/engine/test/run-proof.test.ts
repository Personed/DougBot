import { afterEach, describe, expect, test } from "bun:test";
import { schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import {
  addRunStep,
  drainOutbox,
  grantScopes,
  listMessages,
  PROOF_MAX,
  postPersonMessage,
  proofOf,
  proofUrl,
  runProof,
  STEP_RESULT_CHARS,
  stepOutcome,
  stepOutcomeOf,
  stepResult,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** Proof on delivery (docs/adr/doug-0040-proof-on-delivery.md): what a run delivered, read from its steps. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

describe("proofOf", () => {
  test("files, screenshots, tasks, pages and outside actions, from what the steps returned", () => {
    expect(
      proofOf(
        [
          { name: "create_issue", data: { issue: { id: "i1", number: 42 } } },
          { name: "create_artifact", data: { artifact: { id: "a1", version: 1, title: "relatorio.pdf" } } },
          { name: "mcp__agentes__browser_screenshot", data: { artifact: { id: "a2", version: 1, title: "x.png" } } },
          {
            name: "notion_create_page",
            external: true,
            content:
              '{"id":"p1","url":"https://api.notion.com/v1/pages/p1","permalink":"https://notion.so/acme/Plano-p1?pvs=4"}',
          },
        ],
        [{ tool: "mail_send", targets: ["email:ana@acme.com"] }],
      ),
    ).toEqual([
      { kind: "file", label: "relatorio.pdf", ref: "a1" },
      { kind: "image", label: "", ref: "a2" },
      { kind: "task", label: "#42", ref: "42" },
      { kind: "link", label: "notion.so/acme/Plano-p1", ref: "https://notion.so/acme/Plano-p1" },
      { kind: "action", label: "ana@acme.com" },
    ]);
  });

  test("never from a failed call, a read, or a page with a query; one item per thing", () => {
    expect(
      proofOf([
        { name: "create_artifact", isError: true, data: { artifact: { id: "a1", title: "x" } } },
        // A read names pages too: only a call that makes or changes something proves it.
        { name: "github_get_pr", external: true, content: '{"html_url":"https://github.com/acme/app/pull/7"}' },
        { name: "address_lookup", external: true, content: '{"permalink":"https://maps.acme.com/a"}' },
        { name: "update_issue", data: { issue: { id: "i1", number: 42 } } },
        { name: "comment_issue", data: { issue: { id: "i1", number: 42 } } },
      ]),
    ).toEqual([{ kind: "task", label: "#42", ref: "42" }]);
    expect(proofUrl("https://drive.google.com/file/d/1?token=abc#x")).toBe("https://drive.google.com/file/d/1");
    expect(proofUrl("http://acme.com/a")).toBeNull();
    expect(proofUrl("https://user:pw@acme.com/a")).toBeNull();
  });

  test("team actions: a pull request and a page open, at most PROOF_MAX", () => {
    const items = proofOf(
      [],
      [
        { tool: "open_pull_request", targets: ["github:acme/app#212", "github:acme/app@fix/login"] },
        { tool: "curl", targets: ["url:hooks.acme.com/deal"] },
        ...Array.from({ length: 8 }, (_, i) => ({ tool: "mail_send", targets: [`email:p${i}@acme.com`] })),
      ],
    );
    expect(items.slice(0, 3)).toEqual([
      { kind: "link", label: "app#212", ref: "https://github.com/acme/app/issues/212" },
      { kind: "link", label: "app@fix/login", ref: "https://github.com/acme/app/tree/fix/login" },
      { kind: "link", label: "hooks.acme.com/deal", ref: "https://hooks.acme.com/deal" },
    ]);
    expect(items).toHaveLength(PROOF_MAX);
  });
});

describe("on the reply", () => {
  const DRIVE = ["drive:read", "drive:write"].map((scope) => ({ connectionId: null, scope }));
  const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1));

  test("the reply that delivers a file carries it; the next message only what came after", async () => {
    f = await setup({
      artifactTools: true,
      reply: (req) => {
        const text = last(req);
        if (text.includes("tool_result")) return { chunks: ["Pronto, está no Drive."] };
        if (text.includes("monta o relatório"))
          return {
            chunks: [],
            toolUses: [{ name: "create_artifact", input: { title: "Relatório", kind: "document", markdown: "# Q3" } }],
          };
        return { chunks: ["Claro."] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, DRIVE);
    const post = (body: string) =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
    await post("@dev monta o relatório");
    await drainOutbox(f.db, f.handlers);
    const [file] = await f.db.select().from(schema.artifacts);
    const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1);
    expect(reply?.meta.proof).toEqual([{ kind: "file", label: "Relatório", ref: file?.id }]);

    // A run that delivered nothing says nothing.
    await post("@dev tudo certo?");
    await drainOutbox(f.db, f.handlers);
    const next = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1);
    expect(next?.body).toBe("Claro.");
    expect(next?.meta.proof).toBeUndefined();
  });

  test("files people here can't see take no visible file's place in the line", async () => {
    f = await setup({
      artifactTools: true,
      reply: (req) => {
        const text = last(req);
        if (text.includes("tool_result")) return { chunks: ["Pronto."] };
        if (text.includes("monta o relatório"))
          return {
            chunks: [],
            toolUses: [{ name: "create_artifact", input: { title: "Relatório", kind: "document", markdown: "# Q3" } }],
          };
        return { chunks: ["Claro."] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, DRIVE);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta o relatório",
    });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns);
    const [file] = await f.db.select().from(schema.artifacts);
    if (!run || !file) throw new Error("no run");
    // More files than the line keeps that nobody here may open (another conversation's, or gone), sorted before the
    // task it opened: they must not push the task out.
    for (let i = 0; i < PROOF_MAX + 2; i++)
      await addRunStep(f.db, run, "tool_result", {
        name: "create_artifact",
        data: { artifact: { id: crypto.randomUUID(), title: `oculto ${i}` } },
      });
    await addRunStep(f.db, run, "tool_result", { name: "create_issue", data: { issue: { id: "i7", number: 7 } } });
    const proof = await runProof(f.db, run);
    expect(proof.items).toEqual([
      { kind: "file", label: "Relatório", ref: file.id },
      { kind: "task", label: "#7", ref: "7" },
    ]);
  });
});

describe("stepResult: a step's result in a few words, under its title in the agent's pane", () => {
  test("what the step delivered; else none; never a line a tool wrote as text", () => {
    // A file it saved names the line, a task its number.
    expect(
      stepResult({
        name: "create_artifact",
        content: "ok",
        data: { artifact: { id: "a1", title: "Relatório da semana" } },
      }),
    ).toBe("Relatório da semana");
    expect(stepResult({ name: "update_issue", content: "ok", data: { issue: { number: 12 } } })).toBe("#12");
    // Words a tool put in its data are not read: what it did comes as counts (`stepOutcome`).
    expect(stepResult({ name: "x", content: "ok", data: { summary: "18 posts em 3 contas" } })).toBeNull();
    // Nothing to say: the pane keeps the app's name.
    expect(stepResult({ name: "web_search", content: "results…" })).toBeNull();
    // A failed call says nothing, whatever it carried.
    expect(stepResult({ name: "x", isError: true, data: { artifact: { id: "a1", title: "R" } } })).toBeNull();
  });

  test("one line of plain text, cut short: never the raw output, never a control character", () => {
    const long = stepResult({
      name: "create_artifact",
      data: { artifact: { id: "a1", title: `posts\n\u0007lidos ${"muito ".repeat(20)}` } },
    });
    expect(long?.length).toBeLessThanOrEqual(STEP_RESULT_CHARS);
    expect(long).toMatch(/^posts lidos muito/);
    expect(long?.endsWith("…")).toBe(true);
    expect([...(long ?? "")].every((ch) => (ch.codePointAt(0) ?? 0) >= 32)).toBe(true);
    // The output itself is never read for the line.
    expect(stepResult({ name: "x", content: "SECRET TOKEN 123" })).toBeNull();
  });
});

describe("stepOutcome: what a call that did work came to, as counts the apps put in words", () => {
  test("a tool's outcome is read back checked: a known code and whole numbers", () => {
    const data = { outcome: stepOutcomeOf("posts_read", 18, { of: 3 }) };
    expect(stepOutcome({ data })).toEqual({ code: "posts_read", count: 18, of: 3 });
    expect(stepOutcome({ data: { outcome: stepOutcomeOf("task_created", 1, { n: 12 }) } })).toEqual({
      code: "task_created",
      count: 1,
      n: 12,
    });
    // Whatever else rides there is not an outcome.
    expect(stepOutcome({ data: { outcome: { code: "posts_read", count: "18" } } })).toBeNull();
    expect(stepOutcome({ data: { outcome: { code: "anything", count: 1 } } })).toBeNull();
    expect(stepOutcome({ data: { outcome: { code: "posts_read", count: -1 } } })).toBeNull();
    expect(stepOutcome({ data: null })).toBeNull();
    // A failed call came to nothing.
    expect(stepOutcome({ isError: true, data })).toBeNull();
  });
});
