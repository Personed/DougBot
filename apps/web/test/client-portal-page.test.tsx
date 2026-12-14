import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ClientPortalPage } from "@/pages/ClientPortalPage";
import { settle } from "./render";

// The client's page in the team portal's structure (docs/adr/doug-0105-client-portal-loop.md §4): what waits on the
// client by type, a post opened as Instagram shows it (which tells the server it was seen), and the decisions it sends.

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

const post = (over: Record<string, unknown>) => ({
  id: "p1",
  title: "Campanha de Verão",
  type: "carousel",
  status: "sent",
  caption: "Legenda do post #verao",
  version: 1,
  versions: [
    {
      version: 1,
      at: "2026-12-01T12:00:00Z",
      note: null,
      cover: null,
      media: [
        { id: "f1", kind: "image", name: "1.png" },
        { id: "f2", kind: "image", name: "2.png" },
      ],
    },
  ],
  marks: [],
  history: [{ id: "h1", kind: "sent", at: "2026-12-01T12:00:00Z", version: 1, by: null, text: null }],
  scheduledFor: null,
  publishedAt: null,
  postUrl: null,
  updatedAt: "2026-12-01T12:00:00Z",
  can: { mark: true, approve: true },
  ...over,
});

function serve(posts: unknown[], source: string | null = null) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    if (url === "/p/api/tok-123") {
      return Response.json({
        source,
        team: { name: "Estúdio Farol" },
        client: { name: "Café Aurora", handle: "cafeaurora", logo: false },
        posts,
        notices: [{ id: "n1", kind: "new_post", postId: "p1", version: 1, at: "2026-12-01T12:00:00Z", read: false }],
      });
    }
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  return calls;
}

describe("the client's page", () => {
  test("lists what waits by type, opens a post as Instagram shows it, and approves the version on screen", async () => {
    const calls = serve([post({}), post({ id: "p2", title: "Reel do menu", type: "reel" })]);
    const view = render(<ClientPortalPage token="tok-123" />);
    await settle(4);
    expect(view.getAllByText(/Carross|Carousel/).length).toBeGreaterThan(0);
    expect(view.getByText("Campanha de Verão")).toBeTruthy();
    expect(view.getByText("Reel do menu")).toBeTruthy();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: /(Revisar|Review) Campanha de Verão/ }));
    });
    await settle(3);
    // Opening it is the client seeing it.
    expect(calls.some((c) => c.url === "/p/api/tok-123/posts/p1/open" && c.method === "POST")).toBe(true);
    expect(view.container.querySelector(".ig .ig-head")?.textContent).toContain("cafeaurora");
    expect(view.container.querySelectorAll(".ig-slide img")).toHaveLength(2);

    await act(async () => {
      fireEvent.click(view.getAllByRole("button", { name: /^(Aprovar|Approve)$/ })[0] as HTMLElement);
    });
    await settle(3);
    const approve = calls.find((c) => c.url === "/p/api/tok-123/posts/p1/approve");
    expect(approve?.method).toBe("POST");
    expect(JSON.parse(String(approve?.body))).toMatchObject({ version: 1 });
  });

  test("a client's drafts read as drafts and go together with one tap", async () => {
    const calls = serve([
      post({
        marks: [
          {
            id: "m1",
            version: 1,
            page: 1,
            x: 0.5,
            y: 0.5,
            atSeconds: null,
            text: "Título maior",
            voice: null,
            attachments: [],
            links: [],
            sentAt: null,
            at: "2026-12-01T12:10:00Z",
            by: "client",
          },
        ],
      }),
    ]);
    const view = render(<ClientPortalPage token="tok-123" />);
    await settle(4);
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: /(Revisar|Review) Campanha de Verão/ }));
    });
    await settle(3);
    expect(view.getByText("Título maior")).toBeTruthy();
    expect(view.container.querySelector(".cp-pin[data-draft]")).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.getAllByRole("button", { name: /(Enviar ajuste|Send change)/ })[0] as HTMLElement);
    });
    await settle(3);
    expect(calls.some((c) => c.url === "/p/api/tok-123/posts/p1/send" && c.method === "POST")).toBe(true);
  });

  test("offers the server's source in one quiet link, where the server offers it", async () => {
    const source = "https://doug.example.com/source/talos-source-abc.tar.gz";
    const name = /^(Código-fonte|Source code)$/;
    serve([post({})], source);
    const view = render(<ClientPortalPage token="tok-123" />);
    await settle(4);
    expect(view.getAllByRole("link", { name }).map((a) => a.getAttribute("href"))).toEqual([source]);
    cleanup();
    serve([post({})]);
    const without = render(<ClientPortalPage token="tok-123" />);
    await settle(4);
    expect(without.queryByRole("link", { name })).toBeNull();
  });

  test("a link that names nothing says so", async () => {
    globalThis.fetch = (async () => new Response("Not found", { status: 404 })) as unknown as typeof fetch;
    const view = render(<ClientPortalPage token="tok-gone" />);
    await settle(4);
    expect(view.getByText(/(Este link não abre nada|This link doesn't open anything)/)).toBeTruthy();
  });
});
