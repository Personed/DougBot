import { expect, test } from "bun:test";
import { renderStoryboardMedia } from "../src/storyboard";

const scenes = [
  { title: "Revisão", caption: "50% do roteiro: revisão concluída", seconds: 1 },
  { title: "Entrega", caption: "Prévia para aprovação", seconds: 1 },
];

test("rejects unsupported and unbounded renders before starting ffmpeg", async () => {
  expect(await renderStoryboardMedia(scenes, "gif", { binary: null })).toBeNull();
  expect(await renderStoryboardMedia([{ title: "Cena", caption: "Texto", seconds: 61 }], "mp4")).toBeNull();
  expect(await renderStoryboardMedia(scenes, "mp4", { signal: AbortSignal.abort() })).toBeNull();
});

test.skipIf(!Bun.which("ffmpeg"))(
  "renders an MP4 and a GIF with literal captions",
  async () => {
    const mp4 = await renderStoryboardMedia(scenes, "mp4");
    const gif = await renderStoryboardMedia(scenes, "gif");
    const ascii = new TextDecoder();
    expect(ascii.decode(mp4?.slice(4, 8))).toBe("ftyp");
    expect(ascii.decode(gif?.slice(0, 6))).toBe("GIF89a");
  },
  20_000,
);
