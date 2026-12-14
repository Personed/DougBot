import { describe, expect, test } from "bun:test";
import { COMPUTER_USE_STOP_PROTOCOL, type ComputerUseAgent } from "@talos/adapters/machine-protocol";
import type { ControlAppUse, ControlBrowser } from "@talos/adapters/runner-control";
import { computerUseView, sameComputerUse, speaksComputerUse } from "../src/control/computer-use";
import type { Home } from "../src/control/store";

const at = new Date().toISOString();
const agent = (agentId: string, using: ComputerUseAgent["using"]): ComputerUseAgent => ({
  agentId,
  agentName: agentId.toUpperCase(),
  using,
  usingAt: at,
});
const use = (agentId: string): ControlAppUse => ({ agentId, app: "Mail", actedAt: at });
const browser = (agentId: string) => ({ agentId }) as ControlBrowser;
const home = (protocol: number | undefined, paired = true) =>
  ({
    hello: protocol === undefined ? null : { type: "hello", control: 1, version: "x", protocol, home: "/h" },
    status: { paired },
  }) as unknown as Pick<Home, "hello" | "status">;

describe("speaksComputerUse", () => {
  test("only a paired runner on protocol 80 or later is asked", () => {
    expect(speaksComputerUse(home(COMPUTER_USE_STOP_PROTOCOL))).toBe(true);
    expect(speaksComputerUse(home(COMPUTER_USE_STOP_PROTOCOL + 3))).toBe(true);
    expect(speaksComputerUse(home(COMPUTER_USE_STOP_PROTOCOL - 1))).toBe(false);
    expect(speaksComputerUse(home(undefined))).toBe(false);
    expect(speaksComputerUse(home(COMPUTER_USE_STOP_PROTOCOL, false))).toBe(false);
  });
});

describe("computerUseView", () => {
  test("an older runner (no list): app uses and browsers stay as they were", () => {
    const view = computerUseView(undefined, [use("a")], [browser("b")]);
    expect(view.agents).toEqual([]);
    expect(view.uses.map((u) => u.agentId)).toEqual(["a"]);
    expect(view.browsers.map((b) => b.agentId)).toEqual(["b"]);
  });

  test("a listed agent drops its apps row: its Stop covers them", () => {
    const view = computerUseView([agent("a", ["computer"])], [use("a"), use("c")], []);
    expect(view.agents.map((a) => a.agentId)).toEqual(["a"]);
    expect(view.uses.map((u) => u.agentId)).toEqual(["c"]);
  });

  test("an agent only in its browser with a browser row shows once, as that row", () => {
    const view = computerUseView(
      [agent("b", ["browser"]), agent("d", ["computer", "browser"])],
      [],
      [browser("b"), browser("d")],
    );
    expect(view.agents.map((a) => a.agentId)).toEqual(["d"]);
    expect(view.browsers.map((b) => b.agentId)).toEqual(["b", "d"]);
  });

  test("an agent in a browser with no browser row still gets its row", () => {
    expect(computerUseView([agent("b", ["browser"])], [], []).agents.map((a) => a.agentId)).toEqual(["b"]);
  });
});

describe("sameComputerUse", () => {
  test("compares what a row shows", () => {
    expect(sameComputerUse([agent("a", ["computer"])], [{ ...agent("a", ["computer"]), usingAt: "later" }])).toBe(true);
    expect(sameComputerUse([agent("a", ["computer"])], [agent("a", ["computer", "browser"])])).toBe(false);
    expect(sameComputerUse([agent("a", ["computer"])], [])).toBe(false);
  });
});
