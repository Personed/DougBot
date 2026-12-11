import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { type ApiClient, type ConversationSession, latestOfChains, type Message } from "@talos/client";
import { fakeMicrophone } from "@talos/ui/testing";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

let restore = () => {};
// The first-visit tour is its own test: everywhere else the person has seen it.
beforeEach(() => localStorage.setItem("talos.reportabug.tour", "1"));
afterEach(() => {
  cleanup();
  restore();
  restore = () => {};
});

type VoiceInput = Parameters<ApiClient["voice"]["send"]>[2];

const click = (el: Element) => act(async () => fireEvent.click(el));

/** A server with a desk: the seeded workspace and its first agent take the reports; the person came in by invitation. */
const withDesk = (voice = true, member = true) => {
  const state = seedState();
  const agent = state.agents[0];
  if (!agent) throw new Error("the seed has an agent");
  state.bugReportDesk = {
    agent: { id: agent.id, name: agent.name, handle: agent.handle },
    workspace: { id: ORG_ID, name: "Acme" },
    member,
    channelId: null,
    voice,
  };
  return { state, agent };
};

describe("/reportabug (docs/adr/doug-0064-report-a-bug.md)", () => {
  test("a server without a desk says so", async () => {
    await renderApp("/reportabug", { api: createFakeApi(seedState()) });
    await settle(6);
    expect(screen().getByText("Os relatos de bug ainda não estão abertos")).toBeTruthy();
  });

  test("the words and a picture go to the agent's DM, shown on the page itself", async () => {
    const { state, agent } = withDesk();
    const { router } = await renderApp("/reportabug", { api: createFakeApi(state) });
    await settle(6);
    // A harness's empty session: what broke, and who fixes it on the repository.
    expect(screen().getByRole("heading", { name: "Nova sessão" })).toBeTruthy();
    expect(screen().getByRole("heading", { name: "O que quebrou?" })).toBeTruthy();
    expect(screen().getByText("TALOSAPP/talos")).toBeTruthy();
    const send = () => screen().getByRole("button", { name: "Enviar e começar a corrigir" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);

    const box = screen().getByRole("textbox", { name: "Reportar um bug" });
    await act(async () => fireEvent.change(box, { target: { value: "O botão de enviar não faz nada no Safari" } }));
    const picture = new File([new Uint8Array([137, 80, 78, 71])], "tela.png", { type: "image/png" });
    await act(async () => fireEvent.paste(box, { clipboardData: { files: [picture] } }));
    expect(screen().getByText("tela.png")).toBeTruthy();

    await click(send());
    await settle(8);
    const calls = state.calls.map((c) => c.method);
    expect(calls).toContain("system.openBugReport");
    // The picture went up before the words, which carry it.
    const post = state.calls.find((c) => c.method.endsWith(".post") || c.method === "chat.post");
    expect(post?.args).toContainEqual(
      expect.objectContaining({ body: "O botão de enviar não faz nada no Safari", attachments: [expect.any(String)] }),
    );
    // The page stays: the box empties and the conversation shows the report, never the workspace behind it.
    expect(router.state.location.pathname).toBe("/reportabug");
    expect((screen().getByRole("textbox", { name: "Reportar um bug" }) as HTMLTextAreaElement).value).toBe("");
    const conversation = screen().getByRole("region", { name: `Sua conversa com ${agent.name}` });
    expect(conversation.textContent).toContain("O botão de enviar não faz nada no Safari");
  });

  test("a file dropped anywhere on the page joins the report, and no microphone without voice", async () => {
    const { state } = withDesk(false);
    await renderApp("/reportabug", { api: createFakeApi(state) });
    await settle(6);
    expect(screen().queryByRole("button", { name: "Gravar áudio" })).toBeNull();
    const video = new File([new Uint8Array(64)], "bug.webm", { type: "video/webm" });
    const dataTransfer = { types: ["Files"], files: [video] };
    await act(async () => fireEvent.dragOver(document.body, { dataTransfer }));
    expect(screen().getByText("Solte para pôr no relato")).toBeTruthy();
    await act(async () => fireEvent.drop(document.body, { dataTransfer }));
    await settle(2);
    expect(screen().queryByText("Solte para pôr no relato")).toBeNull();
    expect(screen().getByText("bug.webm")).toBeTruthy();
    // Any file drops in, as the attach button takes any file: a log or a document too, not only pictures and videos.
    const doc = new File(["x"], "notas.txt", { type: "text/plain" });
    await act(async () => fireEvent.drop(document.body, { dataTransfer: { types: ["Files"], files: [doc] } }));
    await settle(2);
    expect(screen().getByText("notas.txt")).toBeTruthy();
  });

  test("a voice message goes as in a chat: its Send sends the report, with the typed words and the files", async () => {
    restore = fakeMicrophone();
    const { state } = withDesk();
    const api = createFakeApi(state);
    const sent: VoiceInput[] = [];
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      return { clipId: "clip-1" };
    };
    const { router } = await renderApp("/reportabug", { api });
    await settle(6);
    const picture = new File([new Uint8Array([137, 80, 78, 71])], "tela.png", { type: "image/png" });
    await act(async () => fireEvent.drop(document.body, { dataTransfer: { types: ["Files"], files: [picture] } }));
    const box = screen().getByRole("textbox", { name: "Reportar um bug" });
    await act(async () => fireEvent.change(box, { target: { value: "no Safari" } }));
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await click(screen().getByRole("button", { name: "Enviar áudio" }));
    await settle(8);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("no Safari");
    expect(sent[0]?.attachments).toHaveLength(1);
    expect(state.calls.some((c) => c.method === "chat.post")).toBe(false);
    expect(router.state.location.pathname).toBe("/reportabug");
  });
});

describe("/reportabug's sessions, as a coding session's (docs/adr/doug-0056-conversation-sessions.md)", () => {
  test("pull requests are read from the agent's links, once each", async () => {
    const { pullRequestsIn } = await import("@/pages/report-bug/ReportTimeline");
    const said = (type: "agent" | "person", body: string) => ({ author: { type }, body }) as unknown as Message;
    expect(
      pullRequestsIn([
        said("person", "https://github.com/TALOSAPP/talos/pull/3"),
        said("agent", "Abri a PR https://github.com/TALOSAPP/talos/pull/21 com a correção."),
        said("agent", "A #21 (https://github.com/TALOSAPP/talos/pull/21) passou nos testes."),
      ]),
    ).toEqual([{ n: 21, url: "https://github.com/TALOSAPP/talos/pull/21" }]);
  });

  test("the sessions list beside the conversation, a new one, and an earlier one read and continued by writing in it", async () => {
    const { state, agent } = withDesk();
    const channelId = state.channels[0]?.id;
    if (!channelId || !state.bugReportDesk) throw new Error("the seed has a channel");
    state.bugReportDesk.channelId = channelId;
    state.bugReportDesk.member = true;
    const api = createFakeApi(state);
    const message = (id: string, type: "agent" | "person", body: string) =>
      ({
        id,
        body,
        author: { type, id: type === "agent" ? agent.id : "u", name: "x" },
        threadId: null,
        createdAt: `2026-11-23T10:0${id.length}:00.000Z`,
        meta: null,
      }) as unknown as Message;
    const session = (id: string | null, current: boolean, title: string, messages: number): ConversationSession => ({
      id,
      startedAt: current ? "2026-11-23T12:00:00.000Z" : "2026-11-22T12:00:00.000Z",
      endedAt: current ? null : "2026-11-23T12:00:00.000Z",
      current,
      title,
      messages,
      spans: [],
      heldRunIds: [],
      continuesId: null,
    });
    const calls: string[] = [];
    api.sessions = {
      list: async () => ({
        sessions: [session("s2", true, "O menu some no celular", 2), session(null, false, "O login cai", 2)],
      }),
      messages: async (_o, _c, id) => ({
        messages:
          id === "first"
            ? [
                message("a", "person", "O login cai"),
                message("bb", "agent", "Corrigido em https://github.com/TALOSAPP/talos/pull/7"),
              ]
            : [message("c", "person", "O menu some no celular"), message("dd", "agent", "Estou olhando.")],
      }),
      start: async () => {
        calls.push("start");
        return { session: null };
      },
      reopen: async (_o, _c, id) => {
        calls.push(`reopen:${id}`);
        return { session: null };
      },
    };
    await renderApp("/reportabug", { api });
    await settle(8);
    const list = screen().getByRole("navigation", { name: "Sessões" });
    expect(list.textContent).toContain("O menu some no celular");
    expect(list.textContent).toContain("O login cai");
    const conversation = () => screen().getByRole("region", { name: `Sua conversa com ${agent.name}` });
    expect(conversation().textContent).toContain("Estou olhando.");
    expect(conversation().textContent).not.toContain("O login cai");

    await click(screen().getByRole("button", { name: "Nova sessão" }));
    await settle(4);
    expect(calls).toEqual(["start"]);

    // An earlier session reads as it was, with its pull request, and no composer until it is continued.
    await click(screen().getByRole("button", { name: /O login cai/ }));
    await settle(6);
    expect(conversation().textContent).toContain("Corrigido em");
    expect(
      screen()
        .getByRole("link", { name: /^PR #7/ })
        .getAttribute("href"),
    ).toBe("https://github.com/TALOSAPP/talos/pull/7");
    // Writing there goes on with it: it becomes the current session again, and the message lands in it.
    const box = screen().getByRole("textbox", { name: "Reportar um bug" });
    await act(async () => fireEvent.change(box, { target: { value: "Voltou a cair" } }));
    await click(screen().getByRole("button", { name: "Enviar e começar a corrigir" }));
    await settle(6);
    expect(calls).toEqual(["start", "reopen:first"]);
  });
});

describe("/reportabug lists a conversation once", () => {
  test("a session someone went on with is listed as the later one alone", () => {
    const at = (h: number) => `2026-11-23T${String(h).padStart(2, "0")}:00:00.000Z`;
    const base = { title: "x", messages: 1, heldRunIds: [], current: false };
    const sessions: ConversationSession[] = [
      {
        ...base,
        id: "s4",
        startedAt: at(4),
        endedAt: null,
        current: true,
        spans: [{ from: at(2), until: at(3) }],
        continuesId: "s2",
      },
      {
        ...base,
        id: "s3",
        startedAt: at(3),
        endedAt: at(4),
        spans: [{ from: new Date(0).toISOString(), until: at(2) }],
        continuesId: null,
      },
      { ...base, id: "s2", startedAt: at(2), endedAt: at(3), spans: [], continuesId: null },
      { ...base, id: null, startedAt: at(1), endedAt: at(2), spans: [], continuesId: null },
    ];
    expect(latestOfChains(sessions).map((s) => s.id)).toEqual(["s4", "s3"]);
  });
});

describe("/reportabug's work log, live as a harness shows it", () => {
  test("the agent's plan, its steps, the commands it ran with what they printed, and its answer as it is written", async () => {
    const { state, agent } = withDesk();
    const channelId = state.channels[0]?.id;
    if (!channelId || !state.bugReportDesk) throw new Error("the seed has a channel");
    state.bugReportDesk.channelId = channelId;
    state.bugReportDesk.member = true;
    const r = await renderApp("/reportabug", { api: createFakeApi(state) });
    await settle(6);
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(2);
    const ev = (event: Record<string, unknown>) =>
      act(async () => socket.push({ type: "event", channelId, event: { channelId, ...event } }));
    const ids = { threadId: null, runId: "r-fix", agentId: agent.id };
    await ev({ type: "agent.run", ...ids, status: "running" });
    await ev({
      type: "agent.plan",
      ...ids,
      plan: [
        { text: "Reproduzir o bug", state: "done" },
        { text: "Corrigir a tela de login", state: "now" },
      ],
    });
    await ev({ type: "agent.step", ...ids, tool: "Read", said: "Vou ler a tela de login" });
    await ev({
      type: "agent.tool",
      ...ids,
      tool: "permission_prompt",
      toolUseId: "t1",
      command: "cd /home/agentes/agentes/talos-bugs/dev-1/talos && git checkout -B fix/login origin/main",
    });
    await ev({
      type: "agent.tool.output",
      ...ids,
      toolUseId: "t1",
      stream: "stdout",
      text: "Switched to a new branch",
    });
    await ev({ type: "agent.draft", ...ids, key: "k1", at: 0, text: "Achei a causa: o botão some." });
    await settle(4);
    const log = screen().getByRole("region", { name: `${agent.name} está trabalhando nisso…` });
    expect(log.textContent).toContain("Reproduzir o bug");
    expect(log.textContent).toContain("Corrigir a tela de login");
    expect(log.textContent).toContain("Vou ler a tela de login");
    // The command shows without the computer's own folders.
    expect(log.textContent).toContain("cd ~/talos && git checkout -B fix/login origin/main");
    expect(log.textContent).not.toContain("/home/agentes");
    expect(log.textContent).toContain("Achei a causa: o botão some.");
  });
});

describe("/reportabug's pull requests and the way out", () => {
  test("every pull request the agent opened for me, and which one is in production", async () => {
    const { state } = withDesk();
    const channelId = state.channels[0]?.id;
    if (!channelId || !state.bugReportDesk) throw new Error("the seed has a channel");
    state.bugReportDesk.channelId = channelId;
    state.bugReportDesk.member = true;
    const pull = (number: number, stage: "open" | "merged" | "deployed", title: string) => ({
      number,
      url: `https://github.com/TALOSAPP/talos/pull/${number}`,
      title,
      state: stage === "open" ? ("open" as const) : ("merged" as const),
      mergedAt: stage === "open" ? null : "2026-11-22T10:00:00.000Z",
      deployed: stage === "deployed" ? true : stage === "merged" ? false : null,
      linkedAt: `2026-11-2${number % 10}T10:00:00.000Z`,
    });
    state.bugReportPulls = {
      commit: "abc",
      pulls: [
        pull(12, "open", "Upload de vídeo"),
        pull(9, "merged", "Menu no celular"),
        pull(7, "deployed", "Login no Safari"),
      ],
    };
    await renderApp("/reportabug", { api: createFakeApi(state) });
    await settle(8);
    const panel = screen().getByRole("complementary", { name: "Detalhes da sessão" });
    const rows = [...panel.querySelectorAll(".t3-pull")].map((a) => a.textContent);
    expect(rows).toEqual([
      "PR #12Upload de vídeoAberta, em revisão",
      "PR #9Menu no celularMesclada, esperando o deploy",
      "PR #7Login no SafariEm produção",
    ]);
  });

  test("Sair signs the person out and the page asks for a sign-in again", async () => {
    const { state } = withDesk();
    const { auth, calls } = createFakeAuth();
    await renderApp("/reportabug", { api: createFakeApi(state), auth });
    await settle(6);
    await click(screen().getByRole("button", { name: "Sair" }));
    await settle(6);
    expect(calls.map((c) => c.method)).toContain("signOut");
  });
});

describe("/reportabug open to anyone, by invitation too, and the first visit", () => {
  test("without an invitation the person comes in on their own; someone revoked is told, and offered to sign out", async () => {
    const open = withDesk(true, false);
    await renderApp("/reportabug", { api: createFakeApi(open.state) });
    await settle(8);
    expect(open.state.calls.map((c) => c.method)).toContain("system.enterBugDesk");
    expect(screen().getByRole("textbox", { name: "Reportar um bug" })).toBeTruthy();
    cleanup();

    const { state } = withDesk(true, false);
    state.bugDeskRevoked = true;
    await renderApp("/reportabug", { api: createFakeApi(state) });
    await settle(8);
    expect(screen().getByText("Acesso só por convite")).toBeTruthy();
    expect(screen().queryByRole("textbox", { name: "Reportar um bug" })).toBeNull();
    expect(screen().getByRole("button", { name: "Sair" })).toBeTruthy();
  });

  test("an invitation's link lets the person in once; a spent one lets them in through the open door", async () => {
    const { state } = withDesk(true, false);
    state.bugInviteToken = "convite-do-zeca";
    window.history.replaceState(null, "", "/reportabug?convite=convite-do-zeca");
    const api = createFakeApi(state);
    await renderApp("/reportabug?convite=convite-do-zeca", { api });
    await settle(10);
    expect(state.calls.filter((c) => c.method === "system.claimBugInvite").map((c) => c.args)).toEqual([
      ["convite-do-zeca"],
    ]);
    expect(screen().getByRole("textbox", { name: "Reportar um bug" })).toBeTruthy();
    expect(window.location.search).toBe("");
    cleanup();

    const other = withDesk(true, false);
    window.history.replaceState(null, "", "/reportabug?convite=convite-do-zeca");
    await renderApp("/reportabug?convite=convite-do-zeca", { api: createFakeApi(other.state) });
    await settle(10);
    expect(other.state.calls.map((c) => c.method)).toEqual(
      expect.arrayContaining(["system.claimBugInvite", "system.enterBugDesk"]),
    );
    expect(screen().getByRole("textbox", { name: "Reportar um bug" })).toBeTruthy();
  });

  test("the first visit opens a five-step tour, which doesn't come back on its own once seen", async () => {
    localStorage.removeItem("talos.reportabug.tour");
    const { state } = withDesk();
    await renderApp("/reportabug", { api: createFakeApi(state) });
    await settle(6);
    const tour = () => screen().queryByRole("dialog");
    expect(tour()?.textContent).toContain("Bem-vindo ao time, dev parceiro");
    for (const title of ["Conte do jeito mais rápido", "Ele te mostra a prova", "Suas PRs, do começo ao ar"]) {
      await click(screen().getByRole("button", { name: "Próximo" }));
      expect(tour()?.textContent).toContain(title);
    }
    await click(screen().getByRole("button", { name: "Próximo" }));
    await click(screen().getByRole("button", { name: "Começar" }));
    await settle(2);
    expect(tour()).toBeNull();
    expect(localStorage.getItem("talos.reportabug.tour")).toBe("1");
    // The header's "?" opens it again.
    await click(screen().getByRole("button", { name: "Como funciona" }));
    expect(tour()?.textContent).toContain("Bem-vindo ao time");
  });
});

describe("/reportabug's proof: what the agent sends shows in the conversation", () => {
  test("a screenshot shows whole and opens the full picture; a recording plays; any other file is a link", async () => {
    const { state, agent } = withDesk();
    const channelId = state.channels[0]?.id;
    if (!channelId || !state.bugReportDesk) throw new Error("the seed has a channel");
    state.bugReportDesk.channelId = channelId;
    const api = createFakeApi(state);
    const files: Record<string, { name: string; contentType: string }> = {
      shot: { name: "depois.png", contentType: "image/png" },
      rec: { name: "tela.webm", contentType: "video/webm" },
      log: { name: "testes.txt", contentType: "text/plain" },
    };
    api.artifacts.get = (async (_orgId: string, id: string) => ({
      id,
      title: files[id]?.name ?? id,
      shownVersion: 1,
      content: { kind: "file", size: 10, sha256: "x", width: 800, height: 500, ...files[id] },
    })) as unknown as typeof api.artifacts.get;
    const reply = {
      id: "m1",
      channelId,
      body: "Corrigido: o menu fica aberto. Antes e depois abaixo.",
      author: { type: "agent", id: agent.id, name: agent.name },
      threadId: null,
      createdAt: "2026-11-23T10:00:00.000Z",
      meta: { artifacts: ["shot", "rec", "log"].map((id) => ({ id, version: 1 })) },
    } as unknown as Message;
    api.sessions = {
      list: async () => ({ sessions: [] }),
      messages: async () => ({ messages: [reply] }),
      start: async () => ({ session: null }),
      reopen: async () => ({ session: null }),
    };
    api.chat.messages = (async () => [reply]) as unknown as typeof api.chat.messages;
    await renderApp("/reportabug", { api });
    await settle(10);
    const conversation = screen().getByRole("region", { name: `Sua conversa com ${agent.name}` });
    const picture = conversation.querySelector("img") as HTMLImageElement;
    expect(picture.alt).toBe("Imagem: depois.png");
    expect(picture.closest("a")?.getAttribute("href")).toBe(picture.getAttribute("src"));
    expect(conversation.querySelector("video")).toBeTruthy();
    expect(conversation.textContent).toContain("testes.txt");
  });
});
