import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ConversationSession, SessionSummary } from "@talos/client";
import { cleanup } from "@testing-library/react";
import { SessionSummaryCard } from "@/components/ConversationPill";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage, settle } from "./render";

afterEach(() => cleanup());

const session = (summary: Partial<SessionSummary> & Pick<SessionSummary, "status">): ConversationSession => ({
  id: "s-1",
  startedAt: new Date(Date.now() - 3_600_000).toISOString(),
  endedAt: new Date().toISOString(),
  current: false,
  title: "Anota: reunião às 15h",
  messages: 4,
  spans: [],
  heldRunIds: [],
  continuesId: null,
  summary: { title: null, text: null, decisions: [], openItems: [], files: [], ...summary },
});

const show = async (s: ConversationSession) => {
  cleanup();
  await renderPage(<SessionSummaryCard session={s} />, { api: createFakeApi(seedState()), org: true });
  await settle(2);
  return document.body.textContent ?? "";
};

// docs/adr/doug-0056-conversation-sessions.md: a closed session's summary says it is being written while the job runs,
// one quiet line when it couldn't be (the job keeps trying), and the summary once written.
test("a closed session's summary: writing, then a quiet line when it failed, then the summary", async () => {
  expect(await show(session({ status: "pending" }))).toContain("Escrevendo o resumo desta sessão…");
  const failed = await show(session({ status: "failed" }));
  expect(failed).toContain("Não deu para escrever o resumo desta sessão. As mensagens estão todas aqui.");
  expect(failed).not.toContain("Escrevendo");
  const done = await show(
    session({ status: "done", title: "Reunião", text: "Ana marcou a reunião.", decisions: ["15h"] }),
  );
  expect(done).toContain("Ana marcou a reunião.");
  expect(done).toContain("Decidido");
});
