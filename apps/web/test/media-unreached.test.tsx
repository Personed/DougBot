import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { MediaApi } from "@talos/client";
import { ApiError } from "@talos/client";
import { ptBR } from "@talos/i18n";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** The Mídia page says whether this server has no media or only couldn't reach talos.app. */

afterEach(() => cleanup());

const mediaPage = async (error: ApiError) => {
  const api = createFakeApi(seedState({ authConfig: { wallet: "relay", zimMedia: true } }));
  let asked = 0;
  api.media = {
    ...(api.media as MediaApi),
    overview: async () => {
      asked++;
      throw error;
    },
  };
  await renderApp(`/org/${ORG_ID}/media`, { api });
  await settle(8);
  return { asked: () => asked };
};
const page = () => document.querySelector(".media-page")?.textContent ?? "";

describe("the Mídia page without media", () => {
  test("talos.app out of reach is said as that, with a way to try again", async () => {
    const { asked } = await mediaPage(
      new ApiError(404, "media.off", "This server couldn't reach TALOS's wallet relay", { reason: "unreached" }),
    );
    expect(page()).toContain(ptBR.mediaGen.unreached.title);
    expect(page()).toContain("https://talos.app (porta 443)");
    expect(page()).not.toContain(ptBR.mediaGen.off.title);
    const before = asked();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: ptBR.common.retry })));
    await settle(4);
    expect(asked()).toBeGreaterThan(before);
  });

  test("a server with no media still says it isn't set up", async () => {
    await mediaPage(new ApiError(404, "media.off", "This server has no media generation"));
    expect(page()).toContain(ptBR.mediaGen.off.title);
    expect(page()).not.toContain(ptBR.mediaGen.unreached.title);
  });
});
