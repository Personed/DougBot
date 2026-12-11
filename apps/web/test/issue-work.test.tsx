import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { cleanup, within } from "@testing-library/react";
import { IssueTakenLine, IssueWorkCard } from "@/components/IssueWork";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

describe("asking an agent to implement an issue", () => {
  test("the DM thread's root is a card: who asked, the number, the title, the live status and 'Ver issue'", async () => {
    const api = createFakeApi(seedState());
    const issue = await api.issues.create(ORG_ID, { title: "Login quebra no Safari" });
    await renderPage(
      <IssueWorkCard
        work={{ issueId: issue.id, number: issue.number, title: "Título antigo", agentId: ADA_ID }}
        authorId={null}
      />,
      { api, org: true },
    );
    await settle(3);
    const card = document.querySelector(".iw-card") as HTMLElement;
    expect(card.textContent).toContain("Você pediu a tarefa");
    expect(card.textContent).toContain(`#${issue.number}`);
    // The issue's current title and status, not the copy in the message.
    expect(card.textContent).toContain("Login quebra no Safari");
    expect(card.textContent).toContain("A fazer");
    const open = [...card.querySelectorAll("a")].find((a) => a.textContent?.includes("Ver tarefa"));
    expect(open?.getAttribute("href")).toBe(`/org/${ORG_ID}/issues/${issue.number}`);
    // Nothing internal: no ids, no instructions.
    expect(card.textContent).not.toContain(issue.id);
    expect(card.textContent).not.toContain("comment_issue");
  });

  test("where the issue came from: one quiet line with the agent and the link", async () => {
    const message: Message = {
      id: "m-taken",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Took issue #24: Checkout quebra",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        issueTaken: { issueId: "iss_1", number: 24, title: "Checkout quebra", agentId: ADA_ID },
        bodyCode: "issue_taken",
        bodyParams: { number: 24 },
      },
      createdAt: new Date().toISOString(),
    };
    await renderPage(<IssueTakenLine message={message} />, { api: createFakeApi(seedState()), org: true });
    await settle(2);
    const line = document.querySelector(".iw-line") as HTMLElement;
    expect(line.textContent).toMatch(/Ada pegou a tarefa #24 · Checkout quebra/);
    expect(line.querySelector("a")?.getAttribute("href")).toBe(`/org/${ORG_ID}/issues/24`);
    expect(line.textContent).not.toContain("iss_1");
  });
});

describe("GitHub link visibility under Modo Dev", () => {
  test("hides add-GitHub button when Modo Dev is off and issue has no githubUrl, but keeps existing githubUrl chip", async () => {
    const api = createFakeApi(withChatPrefs(seedState(), {}));
    await renderApp(`/org/${ORG_ID}/issues/131`, { api });
    await settle(6);
    const strip = screen().getByRole("group", { name: "Detalhes da tarefa" });
    expect(within(strip).queryByRole("button", { name: "Adicionar link do GitHub" })).toBeNull();
    cleanup();

    const withLink = createFakeApi(withChatPrefs(seedState(), {}));
    const task = await withLink.issues.get(ORG_ID, 131);
    await withLink.issues.update(ORG_ID, task.id, { githubUrl: "https://github.com/acme/app/pull/40" });
    await renderApp(`/org/${ORG_ID}/issues/131`, { api: withLink });
    await settle(6);
    expect(
      within(screen().getByRole("group", { name: "Detalhes da tarefa" })).getByRole("link", { name: "app#40" }),
    ).toBeTruthy();
  });
});
