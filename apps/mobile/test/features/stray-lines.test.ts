import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveRun } from "@talos/client";
import { draftMessageOf } from "../../src/features/chat/logic";

const BLOCK = "::block[01a2429e-2db1-7442-9689-0e0fce13ae73]";

/*
 * An agent's line in an answer line's shape that draws nothing (docs/adr/doug-0054-rich-answers.md) never shows on the
 * phone: not while the reply is written, not in the message once posted, even from a server before it read them out.
 */
describe("an agent's stray answer line on the phone", () => {
  test("never shows while the reply is written", () => {
    const run = {
      runId: "r1",
      channelId: "c1",
      agentId: "a1",
      status: "running",
      steps: [],
      draft: { key: "1.0", text: `Objetivo: atrair compradores.\n${BLOCK}` },
    } as unknown as LiveRun;
    expect(draftMessageOf(run, null)?.body).toBe("Objetivo: atrair compradores.\n");
  });

  test("never shows in the posted message: the row reads an agent's words without it", () => {
    const row = readFileSync(join(import.meta.dir, "../../src/features/chat/MessageRow.tsx"), "utf8");
    expect(row).toContain("const body = withoutReviewLinks(isAgent ? withoutStrayDirectives(fullBody) : fullBody);");
  });
});
