import { afterEach, expect, test } from "bun:test";
import { forgetYouTube } from "@talos/engine";
import { CODING_PLANS, learnPlanModels } from "@talos/providers/plans";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  forgetYouTube();
  learnPlanModels({ opencode: CODING_PLANS.opencode.claudeCode.models });
  await t.close();
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

test("a YouTube link's card: title and picture through the server, members only (doug-0150)", async () => {
  const asked: string[] = [];
  t = await createTestServer({
    http: (async (url: string) => {
      asked.push(url);
      if (url.startsWith("https://www.youtube.com/oembed")) {
        return url.includes("aaaaaaaaaaa")
          ? new Response("Not Found", { status: 404 })
          : Response.json({ title: "Um vídeo", author_name: "Canal" });
      }
      return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch,
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}/youtube`;

  const video = await owner(`${base}/dQw4w9WgXcQ`);
  expect(video.status).toBe(200);
  expect(await video.json()).toEqual({ title: "Um vídeo", channel: "Canal" });
  const picture = await owner(`${base}/dQw4w9WgXcQ/picture`);
  expect(picture.status).toBe(200);
  expect(picture.headers.get("content-type")).toBe("image/jpeg");
  expect(asked.some((u) => u === "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")).toBe(true);

  expect((await owner(`${base}/aaaaaaaaaaa`)).status).toBe(404);
  expect((await owner(`${base}/not-an-id`)).status).toBe(400);

  // Invited, never accepted: signed up but not in the workspace.
  await owner(`/api/app/organizations/${orgId}/invitations`, {
    json: { email: "stranger@example.com", role: "member" },
  });
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  expect([403, 404]).toContain((await stranger(`${base}/dQw4w9WgXcQ`)).status);
  expect((await browser(t)(`${base}/dQw4w9WgXcQ`)).status).toBe(401);
});

test("Atualizar modelos: the plans' lists read now, then the same answer as GET /models (doug-0150 §5)", async () => {
  const asked: string[] = [];
  t = await createTestServer({
    http: (async (url: string) => {
      asked.push(url);
      return Response.json({
        data: [
          {
            id: "glm-6",
            name: "GLM-6",
            type: "chat",
            canonical_id: "zhipuai/glm-6",
            capabilities: { tools: { supported: true } },
          },
        ],
      });
    }) as unknown as typeof fetch,
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  await seedOrg(owner);

  const res = await owner("/api/app/models/refresh", { json: {} });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    models: unknown[];
    defaultModel: string;
    planModels: Record<string, { id: string }[]>;
  };
  expect(asked).toContain(CODING_PLANS.opencode.modelsUrl as string);
  expect(body.planModels.opencode?.map((m) => m.id)).toContain("glm-6");
  expect(body.models.length).toBeGreaterThan(0);

  // A few a minute per person, never a loop against the makers.
  const statuses: number[] = [];
  for (let i = 0; i < 4; i++) statuses.push((await owner("/api/app/models/refresh", { json: {} })).status);
  expect(statuses.at(-1)).toBe(429);
  expect((await browser(t)("/api/app/models/refresh", { json: {} })).status).toBe(401);
});
