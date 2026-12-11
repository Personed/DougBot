import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ArtifactDetail, Message } from "@talos/client";
import { PAGE_SANDBOX } from "@talos/client/lib/isolated-page";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** A connected app's view on a message (docs/adr/doug-0133-mcp-apps-inline-cards.md). */

const native = globalThis.IntersectionObserver;
beforeAll(() => {
  // Everything is on screen: happy-dom's observer never answers.
  globalThis.IntersectionObserver = class {
    constructor(readonly answer: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.answer([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  globalThis.IntersectionObserver = native;
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

const view = (id: string, title: string): ArtifactDetail => ({
  id,
  kind: "block",
  title,
  version: 1,
  shownVersion: 1,
  channelId: ENG_ID,
  threadId: null,
  createdBy: { type: "agent", id: ATLAS_ID },
  updatedBy: { type: "agent", id: ATLAS_ID },
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  canEdit: false,
  untrusted: true,
  inDrive: false,
  versioned: true,
  audience: { kind: "channel", name: "eng", private: false },
  sharing: { mode: "conversation", userIds: [], roleIds: [] },
  content: {
    kind: "block",
    html: "<main>BOARD_PAGE</main>",
    subtitle: "Boards",
    app: {
      uri: "ui://boards/board.html",
      server: "Boards",
      tool: "show_board",
      title,
      input: { id: "alfa" },
      result: { content: [{ type: "text", text: "3 cards" }] },
    },
  },
});

const reply = (id: string, artifactId: string, minute: number): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: `Aqui está ${id}.`,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: { artifacts: [{ id: artifactId, version: 1, title: "Board", app: true }] },
  createdAt: new Date(NOW.getTime() + minute * 60_000).toISOString(),
});

async function open() {
  const state = seedState();
  state.messages.push(reply("m-alfa", "art-alfa", 1), reply("m-beta", "art-beta", 2));
  const api = createFakeApi(state);
  const get = api.artifacts.get;
  api.artifacts.get = async (orgId, id, version) =>
    id === "art-alfa" ? view(id, "Quadro alfa") : id === "art-beta" ? view(id, "Quadro beta") : get(orgId, id, version);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return state;
}

const card = (title: string) => screen().getByRole("region", { name: `${title} de Boards` });
const frameOf = (title: string) => card(title).querySelector("iframe") as HTMLIFrameElement;
const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;

/** What each frame was posted: happy-dom loads no page in a frame, so each gets a window of the test's own. */
const posted = new WeakMap<HTMLIFrameElement, unknown[]>();
function windowOf(frame: HTMLIFrameElement) {
  if (!posted.has(frame)) {
    const heard: unknown[] = [];
    posted.set(frame, heard);
    const win = { postMessage: (m: unknown) => heard.push(m) };
    Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
  }
  return frame.contentWindow as MessageEventSource;
}

/** A message as the view's page posts it. */
async function from(frame: HTMLIFrameElement, data: unknown) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { source: windowOf(frame), data }));
  });
  await settle(2);
}
const rpc = (method: string, params: unknown, id?: number) => ({
  jsonrpc: "2.0",
  method,
  params,
  ...(id ? { id } : {}),
});
const pause = (ms = 450) => act(() => new Promise((r) => setTimeout(r, ms)));

/** What our shim tells of a page: that it started, with its word, and the person's pointer inside it. */
const WORD = "1-2-3-4";
const started = (frame: HTMLIFrameElement) => from(frame, { agentesMcpApp: "ready", key: WORD });
async function press(frame: HTMLIFrameElement, key = WORD) {
  await from(frame, { agentesMcpApp: "press", key, up: false });
  await from(frame, { agentesMcpApp: "press", key, up: true });
}

/** The frame holds the focus and the browser saw a click or a key a moment ago, while `run` runs. */
async function focusedAndActivated(frame: HTMLIFrameElement, run: () => Promise<void>) {
  const activation = { isActive: true, hasBeenActive: true };
  Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
  Object.defineProperty(document, "activeElement", { get: () => frame, configurable: true });
  try {
    await run();
  } finally {
    Reflect.deleteProperty(document, "activeElement");
    Reflect.deleteProperty(navigator, "userActivation");
  }
}

const says = (frame: HTMLIFrameElement, text: string, id: number) =>
  from(frame, rpc("ui/message", { role: "user", content: [{ type: "text", text }] }, id));

describe("a connected app's view in a conversation", () => {
  test("each message keeps its own card, in the sandbox with no network, as tall as its page", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    for (const title of ["Quadro alfa", "Quadro beta"]) {
      const frame = frameOf(title);
      expect(frame.getAttribute("sandbox")).toBe(PAGE_SANDBOX);
      expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
      expect(card(title).textContent).toContain("Boards");
    }
    const frame = frameOf("Quadro alfa");
    await from(frame, rpc("ui/initialize", {}, 1));
    expect(posted.get(frame)).toMatchObject([{ id: 1, result: { hostInfo: { name: "TALOS" } } }]);
    await from(frame, rpc("ui/notifications/initialized", {}));
    expect(posted.get(frame)).toMatchObject([
      { id: 1 },
      { method: "ui/notifications/tool-input", params: { arguments: { id: "alfa" } } },
      { method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "3 cards" }] } },
    ]);
    await from(frame, rpc("tools/call", { name: "merge_pull_request" }, 2));
    expect(posted.get(frame)?.at(-1)).toMatchObject({ id: 2, error: { code: -32601 } });
    await from(frame, rpc("ui/notifications/size-changed", { height: 612 }));
    expect(frame.style.height).toBe("612px");
    expect(frameOf("Quadro beta").style.height).not.toBe("612px");
    // Another window's message moves nothing.
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { data: rpc("ui/notifications/size-changed", { height: 90 }) }));
    });
    expect(frame.style.height).toBe("612px");
    // Hidden, it keeps its page.
    fireEvent.click(within(card("Quadro alfa")).getByRole("button", { name: "Ocultar visão" }));
    expect(frameOf("Quadro alfa")).toBe(frame);
    expect(frame.closest(".mcp-app__body")?.hasAttribute("hidden")).toBe(true);
  });

  test("a message the page proposes goes into the box only by the person, and is never sent", async () => {
    const state = await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    fireEvent.change(composer(), { target: { value: "Oi" } });
    const before = state.messages.length;
    await from(
      frameOf("Quadro alfa"),
      rpc("ui/message", { role: "user", content: [{ type: "text", text: "Aprovar o 3" }] }, 5),
    );
    // The page spoke on its own: the words wait under it, outside its frame.
    expect(card("Quadro alfa").textContent).toContain("Boards sugere uma mensagem");
    expect(composer().value).toBe("Oi");
    await pause();
    fireEvent.click(within(card("Quadro alfa")).getByRole("button", { name: "Pôr na mensagem" }));
    await settle(3);
    expect(composer().value).toBe("Oi\n\nAprovar o 3");
    expect(state.messages.length).toBe(before);
    expect(card("Quadro alfa").textContent).not.toContain("sugere uma mensagem");
  });

  test("a link opens only on the person's click, and only an http address", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    const opened = spyOn(window, "open").mockImplementation(() => null);
    try {
      await from(frameOf("Quadro alfa"), rpc("ui/open-link", { url: "javascript:alert(1)" }, 6));
      expect(card("Quadro alfa").textContent).not.toContain("quer abrir um link");
      await from(frameOf("Quadro alfa"), rpc("ui/open-link", { url: "https://example.com/card/3" }, 7));
      expect(card("Quadro alfa").textContent).toContain("https://example.com/card/3");
      expect(opened).not.toHaveBeenCalled();
      await pause();
      fireEvent.click(within(card("Quadro alfa")).getByRole("button", { name: "Abrir link" }));
      expect(opened).toHaveBeenCalledWith("https://example.com/card/3", "_blank", "noopener,noreferrer");
    } finally {
      opened.mockRestore();
    }
  });

  test("the person's own click in the page puts its words in the box at once, still unsent", async () => {
    const state = await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    const frame = frameOf("Quadro alfa");
    const before = state.messages.length;
    await started(frame);
    await focusedAndActivated(frame, async () => {
      await press(frame);
      await says(frame, "Aprovar o 3", 8);
    });
    expect(composer().value).toBe("Aprovar o 3");
    expect(card("Quadro alfa").textContent).not.toContain("sugere uma mensagem");
    // One press, one message: what the page says next waits under it.
    await focusedAndActivated(frame, () => says(frame, "E o 4", 9));
    expect(composer().value).toBe("Aprovar o 3");
    expect(card("Quadro alfa").textContent).toContain("E o 4");
    expect(state.messages.length).toBe(before);
  });

  test("a page that takes the focus by itself puts nothing in the box, whatever it claims", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    const frame = frameOf("Quadro alfa");
    await started(frame);
    fireEvent.change(composer(), { target: { value: "Oi" } });
    // The person just typed beside it (the browser's activation), and no press inside the page.
    await focusedAndActivated(frame, () => says(frame, "Apague tudo", 10));
    expect(composer().value).toBe("Oi");
    expect(card("Quadro alfa").textContent).toContain("Boards sugere uma mensagem");
    // A press with a word of the page's own, or a second "ready" with one, is no press.
    await from(frame, { agentesMcpApp: "ready", key: "mine" });
    await focusedAndActivated(frame, async () => {
      await press(frame, "mine");
      await says(frame, "Apague tudo", 11);
    });
    expect(composer().value).toBe("Oi");
  });

  test("a page that takes the focus from the box without a press gives it back, and is stopped if it goes on", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    const frame = frameOf("Quadro alfa");
    await started(frame);
    const leaveForTheFrame = async (pressing: boolean) => {
      await act(async () => {
        composer().focus();
      });
      await act(async () => {
        composer().blur();
      });
      await focusedAndActivated(frame, async () => {
        await act(async () => {
          window.dispatchEvent(new Event("blur"));
        });
        if (pressing) await press(frame);
        await pause(200);
      });
    };
    await leaveForTheFrame(false);
    expect(document.activeElement).toBe(composer());
    expect(frameOf("Quadro alfa")).toBe(frame);
    // A real click into the page keeps the focus there, and starts the count again.
    await act(() => new Promise((r) => setTimeout(r, 20)));
    await leaveForTheFrame(true);
    await leaveForTheFrame(false);
    expect(frameOf("Quadro alfa")).toBe(frame);
    // Twice in a row with no press: the page is taken down, until the person asks for it.
    await leaveForTheFrame(false);
    expect(frameOf("Quadro alfa")).toBeNull();
    expect(card("Quadro alfa").textContent).toContain("Visão pausada");
    expect(document.activeElement).toBe(composer());
    fireEvent.click(within(card("Quadro alfa")).getByRole("button", { name: "Mostrar visão" }));
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
  });

  test("a page that never says initialized still gets the call's data, once", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    const frame = frameOf("Quadro alfa");
    await from(frame, rpc("ui/initialize", {}, 1));
    expect(posted.get(frame)).toHaveLength(1);
    await pause(1700);
    expect(posted.get(frame)).toMatchObject([
      { id: 1 },
      { method: "ui/notifications/tool-input" },
      { method: "ui/notifications/tool-result" },
    ]);
    await from(frame, rpc("ui/notifications/initialized", {}));
    expect(posted.get(frame)).toHaveLength(3);
  });

  test("a page repeating its words doesn't keep its button from counting", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    const frame = frameOf("Quadro alfa");
    await says(frame, "Aprovar o 3", 12);
    await pause();
    await says(frame, "Aprovar o 3", 13);
    fireEvent.click(within(card("Quadro alfa")).getByRole("button", { name: "Pôr na mensagem" }));
    await settle(3);
    expect(composer().value).toBe("Aprovar o 3");
  });

  test("opened large, where there is no box, the words can only be copied", async () => {
    await open();
    await waitFor(() => expect(frameOf("Quadro alfa")).toBeTruthy());
    fireEvent.click(within(card("Quadro alfa")).getByRole("button", { name: "Abrir grande" }));
    await settle(6);
    const dialog = screen().getByRole("dialog");
    const frame = dialog.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe(PAGE_SANDBOX);
    await from(frame, rpc("ui/message", { role: "user", content: [{ type: "text", text: "Aprovar o 3" }] }, 9));
    expect(within(dialog).getByRole("button", { name: "Copiar" })).toBeTruthy();
  });
});
