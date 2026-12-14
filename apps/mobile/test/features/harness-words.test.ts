import { describe, expect, test } from "bun:test";
import { approvalDoing } from "@talos/client/lib/approval-words";
import { partsOf } from "@talos/client/lib/tool-review";
import { translator } from "./fixtures";

/**
 * The screens' sample data says what a server says (the owner's prints of 4 December 2026 read "Quer ads spend" and
 * "Pede para conectar o Conectar Gmail · Conectar Gmail"): an approval's tool as a connector names it, with the verb
 * the app words in the person's language, and an agent's ask to connect an app by the app's name and its own reason.
 */
describe("the harness's requests read as the app words them", () => {
  test("every approval's tool has a verb the app says in Portuguese, never its English name", async () => {
    const t = await translator("pt-BR");
    const { APPROVALS } = await import("../../harness/fixtures");
    for (const a of APPROVALS) {
      // A tool with no verb in its name goes by that name on the card ("ads spend").
      expect({ tool: a.tool, verb: partsOf(a.tool).verb !== null }).toEqual({ tool: a.tool, verb: true });
    }
    const ads = APPROVALS.find((a) => a.title === "R$ 40 em anúncio");
    expect(ads ? approvalDoing(t, ads as never, "pt-BR") : null).toBe("definir orçamento");
  });

  test("an agent's ask to connect an app names the app alone, with the agent's reason under it", async () => {
    const { NOTIFICATIONS } = await import("../../harness/areas/tabs");
    const asks = NOTIFICATIONS.filter((n) => n.kind === "admin_ask" && n.latest.reason === "connector");
    expect(asks.length).toBeGreaterThan(0);
    for (const n of asks) {
      // As `request_connection` writes it (the server's `found.label` and the required `why`).
      expect(String(n.latest.title)).not.toMatch(/^conectar\b/i);
      expect(String(n.latest.text ?? "").trim()).not.toBe("");
    }
  });
});
