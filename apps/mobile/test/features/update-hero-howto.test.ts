import { describe, expect, test } from "bun:test";
import type { ServerUpdate, ServerUpdateNotice } from "@talos/client";
import { howToAlert } from "@talos/client/lib/server-outdated";
import { type en, ptBR } from "@talos/i18n";
import { resolveUpdateHero } from "../../src/features/chats/update-hero";

// The server is behind and the daily check hasn't said so yet (`GET /me` without `updateAvailable`), with no updater
// on the machine: "Atualizar" has to show what to do, never only the card's own sentence over "Fechar".

const behind = (over: Partial<ServerUpdate> = {}): ServerUpdate => ({
  current: "1111111",
  latest: "2222222",
  available: true,
  behind: null,
  changes: [],
  updater: false,
  state: "idle",
  since: null,
  ...over,
});

const words = (tree: typeof en) => (key: string) =>
  key.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], tree) as string;

const press = (input: { serverUpdate: ServerUpdate; notice?: ServerUpdateNotice }, tree = ptBR as typeof en) => {
  const model = resolveUpdateHero({ ...input, locale: "pt-BR", dismissedKeys: new Set() });
  if (!model) throw new Error("no card");
  expect(model.canOneClick).toBe(false);
  return howToAlert(words(tree), model.howTo);
};

describe("Atualizar with no updater and no daily notice yet", () => {
  test("a server too old to say how: the compose command and the guide", () => {
    const how = press({ serverUpdate: behind() });
    expect(how.title).toBe(ptBR.serverOutdated.dialogTitle);
    expect(how.message).toContain("\n\ndocker compose pull && docker compose up -d\n\n");
    expect(how.message).toContain(ptBR.serverOutdated.kept);
    expect(how.message).not.toContain("`");
    expect(how.guideUrl).toBe("https://talos.app/docs/install-on-a-server#upgrades");
  });

  test("the server's own answer wins: a held version gets the command that takes the pin out", () => {
    const command = "sed -i.bak '/^TALOS_IMAGE=/d' .env && docker compose pull && docker compose up -d";
    const how = press({
      serverUpdate: behind({ howTo: { command, guideUrl: "https://example.org/guide", pinned: true } }),
    });
    expect(how.message).toContain(command);
    expect(how.message).toContain("TALOS_IMAGE");
    expect(how.guideUrl).toBe("https://example.org/guide");
  });
});
