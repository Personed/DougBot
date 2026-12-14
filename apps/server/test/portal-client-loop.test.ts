import { afterEach, expect, test } from "bun:test";
import { sendForgottenMarks } from "@talos/engine";
import { type Browser, browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

// The client's page in the team portal's structure (docs/adr/doug-0105-client-portal-loop.md §4): a post opened,
// points marked as drafts with words, prints and links, sent as one request the team reads in full, a new version
// with the team's note, the client's notices, an approval and the final files.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

type Mark = { id: string; page: number | null; text: string; sentAt: string | null; attachments: { id: string }[] };
type Page = {
  team: { name: string };
  client: { name: string; handle: string };
  posts: {
    id: string;
    status: string;
    version: number;
    versions: { version: number; note: string | null; media: { id: string }[] }[];
    marks: Mark[];
    history: { kind: string; by: string | null; text: string | null }[];
    can: { mark: boolean; approve: boolean };
  }[];
  notices: { id: string; kind: string; postId: string; read: boolean }[];
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function start() {
  t = await createTestServer({ approvalPortalEmbedded: true, env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<Browser>[1]) => owner(`/api/app/organizations/${orgId}${path}`, init);
  const { client } = (await (
    await api("/portal-clients/padaria-aurora", { method: "PUT", json: { name: "Padaria Aurora" } })
  ).json()) as { client: { link: string } };
  const token = client.link.split("/").at(-1) as string;
  const portal = t.adapters.approvalPortal as NonNullable<typeof t.adapters.approvalPortal>;
  const page = async () => (await (await t.app.request(`/p/api/${token}`)).json()) as Page;
  const post = async (path: string, body: unknown) =>
    t.app.request(`/p/api/${token}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const form = async (path: string, fields: Record<string, string | Blob>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.append(key, value);
    return t.app.request(`/p/api/${token}${path}`, { method: "POST", body: data });
  };
  return { api, orgId, token, portal, page, post, form };
}

test("a client opens a post, marks two points as drafts, takes one back, sends the rest; the team reads every point", async () => {
  const { api, orgId, portal, page, post, form, token } = await start();
  const a = await portal.upload("1.png", PNG);
  const b = await portal.upload("2.png", PNG);
  const job = await portal.send({
    client: "padaria-aurora",
    type: "carousel",
    files: [a, b],
    title: "Menu",
    caption: "x",
  });
  const id = job.item as string;

  // Opening the page marks nothing: the client saw a post when they open it.
  expect((await page()).posts[0]?.status).toBe("sent");
  expect((await page()).notices.map((n) => [n.kind, n.read])).toEqual([["new_post", false]]);
  expect((await post(`/posts/${id}/open`, { by: "Juliana" })).status).toBe(200);
  let now = await page();
  expect(now.posts[0]?.status).toBe("seen");
  expect(now.posts[0]?.history.map((h) => h.kind)).toEqual(["seen", "sent"]);
  expect(now.notices[0]?.read).toBe(true);

  // Two marks, one with a print and a link; one taken back.
  const first = await form(`/posts/${id}/marks`, {
    version: "1",
    page: "1",
    x: "0.3",
    y: "0.4",
    text: "Título maior",
    files: new File([PNG], "print.png", { type: "image/png" }),
    links: JSON.stringify(["exemplo.com/ref"]),
    by: "Juliana",
  });
  expect(first.status).toBe(200);
  const gone = (await (
    await form(`/posts/${id}/marks`, { version: "1", page: "2", x: "0.5", y: "0.5", text: "Essa não" })
  ).json()) as { id: string };
  expect((await form(`/posts/${id}/marks`, { version: "1", page: "2", text: "Trocar a foto" })).status).toBe(200);
  expect((await t.app.request(`/p/api/${token}/marks/${gone.id}`, { method: "DELETE" })).status).toBe(200);
  now = await page();
  expect(now.posts[0]?.marks.map((m) => [m.text, m.sentAt])).toEqual([
    ["Título maior", null],
    ["Trocar a foto", null],
  ]);
  // A draft is the client's own: the team reads nothing yet, and the post still waits on the client.
  expect((await portal.items()).find((i) => i.id === id)?.clientNotes).toEqual([]);
  // An empty mark, a file that isn't what it says, and a mark on another version are refused.
  expect((await form(`/posts/${id}/marks`, { version: "1", page: "1" })).status).toBe(400);
  const fake = await form(`/posts/${id}/marks`, {
    version: "1",
    text: "x",
    files: new File([new Uint8Array([1, 2, 3])], "x.png", { type: "image/png" }),
  });
  expect(fake.status).toBe(400);
  expect((await form(`/posts/${id}/marks`, { version: "2", text: "x" })).status).toBe(409);

  expect((await post(`/posts/${id}/send`, { by: "Juliana" })).status).toBe(200);
  now = await page();
  expect(now.posts[0]?.status).toBe("adjust_requested");
  expect(now.posts[0]?.marks.every((m) => m.sentAt !== null)).toBe(true);
  const item = (await portal.items()).find((i) => i.id === id);
  expect(item?.clientNotes?.map((n) => [n.page, n.text, n.links, n.attachments?.length])).toEqual([
    [1, "Título maior", ["https://exemplo.com/ref"], 1],
    [2, "Trocar a foto", [], 0],
  ]);
  // Nothing more to send.
  expect((await post(`/posts/${id}/send`, {})).status).toBe(400);
  // The client's print reads through its own link only.
  const printed = now.posts[0]?.marks[0];
  expect(
    (await t.app.request(`/p/api/${token}/marks/${printed?.id}/files/${printed?.attachments[0]?.id}`)).status,
  ).toBe(200);
  // The team reads the whole request and the post's history, and opens the print, from the workspace's board.
  const history = (await (await api(`/portal/clients/padaria-aurora/items/${id}/history`)).json()) as {
    notes: { id: string; page: number | null; text: string; links: string[]; attachments: { id: string }[] }[];
    events: { kind: string; by: string | null }[];
  };
  expect(history.notes.map((n) => [n.page, n.text, n.links, n.attachments.length])).toEqual([
    [1, "Título maior", ["https://exemplo.com/ref"], 1],
    [2, "Trocar a foto", [], 0],
  ]);
  expect(history.events.map((e) => e.kind)).toContain("adjust_requested");
  const print = await api(`/portal/notes/${history.notes[0]?.id}/files/${history.notes[0]?.attachments[0]?.id}`);
  expect(print.status).toBe(200);
  expect(print.headers.get("content-security-policy")).toBe("sandbox");
  expect((await api(`/portal/notes/${history.notes[0]?.id}/files/voice`)).status).toBe(404);
  expect((await api(`/portal/clients/padaria-aurora/items/${crypto.randomUUID()}/history`)).status).toBe(404);
  // Someone outside the workspace reads none of it.
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  expect(
    (await stranger(`/api/app/organizations/${orgId}/portal/clients/padaria-aurora/items/${id}/history`)).status,
  ).toBe(403);
});

test("the team's new version carries its note to the client, who is told, compares and approves", async () => {
  const { portal, page, post, form } = await start();
  const a = await portal.upload("1.png", PNG);
  const job = await portal.send({ client: "padaria-aurora", type: "image", files: [a], title: "Post", caption: "x" });
  const id = job.item as string;
  await form(`/posts/${id}/request`, { version: "1", text: "Mais claro", links: "https://ref.example.com" });
  expect((await page()).posts[0]?.status).toBe("adjust_requested");
  const v2 = await portal.upload("1b.png", PNG);
  await portal.newVersion("padaria-aurora", id, { files: [v2], note: "Clareei a foto." });
  const now = await page();
  expect(now.posts[0]).toMatchObject({ status: "adjusted", version: 2 });
  expect(now.posts[0]?.versions.map((v) => [v.version, v.note])).toEqual([
    [1, null],
    [2, "Clareei a foto."],
  ]);
  expect(now.notices.filter((n) => !n.read).map((n) => n.kind)).toEqual([
    "new_version",
    "request_received",
    "new_post",
  ]);
  // A decision on what the client didn't see is refused; on the version on screen it goes.
  expect((await post(`/posts/${id}/approve`, { version: 1 })).status).toBe(409);
  expect((await post(`/posts/${id}/approve`, { version: 2, by: "Juliana" })).status).toBe(200);
  expect((await post(`/posts/${id}/approve`, { version: 2 })).status).toBe(409);
  expect((await portal.items()).find((i) => i.id === id)?.status).toBe("approved");
  expect((await post("/notices/read", { all: true })).status).toBe(200);
  expect((await page()).notices.every((n) => n.read)).toBe(true);
});

test("a client may approve while its change is being made; a published carousel downloads as one zip", async () => {
  const { portal, page, post, form, token } = await start();
  const a = await portal.upload("1.png", PNG);
  const b = await portal.upload("2.png", PNG);
  const job = await portal.send({
    client: "padaria-aurora",
    type: "carousel",
    files: [a, b],
    title: "Menu",
    caption: "x",
  });
  const id = job.item as string;
  await form(`/posts/${id}/request`, { version: "1", text: "Trocar a capa" });
  await portal.editItem("padaria-aurora", id, { status: "adjusting" });
  expect((await page()).posts[0]?.can).toEqual({ mark: true, approve: true });
  expect((await post(`/posts/${id}/approve`, { version: 1 })).status).toBe(200);
  const zip = await t.app.request(`/p/api/${token}/posts/${id}/download`);
  expect(zip.status).toBe(200);
  expect(zip.headers.get("content-type")).toBe("application/zip");
  expect(zip.headers.get("content-disposition")).toContain("attachment");
  const bytes = new Uint8Array(await zip.arrayBuffer());
  expect(String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0)).toBe("PK");
});

test("marks a client forgot to send go by themselves after twenty minutes", async () => {
  const { api, portal, page, form } = await start();
  const a = await portal.upload("1.png", PNG);
  const job = await portal.send({ client: "padaria-aurora", type: "image", files: [a], title: "Post", caption: "x" });
  const id = job.item as string;
  await form(`/posts/${id}/marks`, { version: "1", page: "1", x: "0.1", y: "0.1", text: "Logo menor" });
  expect(await sendForgottenMarks({ db: t.db })).toBe(0);
  expect(await sendForgottenMarks({ db: t.db }, new Date(Date.now() + 21 * 60_000))).toBe(1);
  const now = await page();
  expect(now.posts[0]?.status).toBe("adjust_requested");
  expect(now.posts[0]?.history.find((h) => h.kind === "adjust_requested")?.text).toBe("auto");
  // The team reads that it went by itself, in words, never the marker.
  const { events } = (await (await api(`/portal/clients/padaria-aurora/items/${id}/history`)).json()) as {
    events: { kind: string; text: string | null; auto: boolean }[];
  };
  expect(events.find((e) => e.kind === "adjust_requested")).toMatchObject({ text: null, auto: true });
});
