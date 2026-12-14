import { afterEach, expect, test } from "bun:test";
import { createArtifact, createChannel, getArtifact } from "../src";
import { createStoryboardPreview } from "../src/storyboard";
import { addMember, type Fixture, setup } from "./fixtures";

let fixture: Fixture | undefined;

afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});

test("only a channel member can render the storyboard, and the preview stays in its conversation", async () => {
  const f = await setup();
  fixture = f;
  const stranger = await addMember(f.db, f.org.id, "member", "storyboard-viewer");
  const channel = await createChannel(f.db, f.owner.id, f.org.id, { name: "storyboards", visibility: "private" });
  const storyboard = await createArtifact(
    f.artifactDeps,
    { type: "agent", agentId: f.agent.id, channelId: channel.id },
    f.org.id,
    {
      title: "Campanha",
      content: {
        kind: "block",
        spec: {
          parts: [
            {
              type: "timeline",
              items: [{ time: "00–02", stage: "Gancho", text: "Roteiro", screen: "Na tela" }],
            },
          ],
        },
      },
    },
  );
  const input = { version: 1, part: "parts.0", format: "gif", locale: "pt-BR" } as const;
  let calls = 0;
  const render: NonNullable<Parameters<typeof createStoryboardPreview>[5]>["render"] = async (scenes) => {
    calls++;
    expect(scenes).toEqual([{ title: "Gancho", caption: "Na tela", seconds: 2 }]);
    return new TextEncoder().encode("GIF89a");
  };
  const create = (userId: string) =>
    createStoryboardPreview(f.artifactDeps, userId, f.org.id, storyboard.id, input, { render });
  await expect(create(stranger.id)).rejects.toThrow();
  expect(calls).toBe(0);
  const preview = await create(f.owner.id);
  expect(calls).toBe(1);
  expect(preview).toMatchObject({ channelId: channel.id, content: { kind: "file", contentType: "image/gif" } });
  await expect(
    getArtifact(f.artifactDeps, { type: "person", userId: stranger.id }, f.org.id, preview.id),
  ).rejects.toThrow();
});
