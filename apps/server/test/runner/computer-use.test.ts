import { expect, test } from "bun:test";
import { COMPUTER_USE_RECENT_MS, COMPUTER_USE_STOP_MS, COMPUTER_USE_STOPPED } from "@talos/adapters/machine-protocol";
import type { ControlJob } from "@talos/adapters/runner-control";
import { ComputerUseStops, computerUseOf, gated } from "../../runner/computer-use";
import { MacDesktopManager } from "../../runner/mac-desktop";

const at = (ms: number) => new Date(ms).toISOString();
const job = (id: string, agent: string, using?: "computer" | "browser", usingAt?: number): ControlJob => ({
  id,
  kind: "brain",
  summary: "turn",
  startedAt: at(0),
  agent: { id: agent, name: agent.toUpperCase() },
  ...(using ? { using, usingAt: at(usingAt ?? 0) } : {}),
});

test("a stopped agent's screen, browser and apps ops are refused for a while, never anyone else's", () => {
  let now = 1_000;
  const stops = new ComputerUseStops(() => now);
  stops.stop("ada");
  expect(() => stops.check("desktop.act", "ada")).toThrow(COMPUTER_USE_STOPPED);
  expect(() => stops.check("browser.batch", "ada")).toThrow(COMPUTER_USE_STOPPED);
  expect(() => stops.check("apps.run", "ada")).toThrow(COMPUTER_USE_STOPPED);
  expect(() => stops.check("mac.open_app", "ada")).toThrow(COMPUTER_USE_STOPPED);
  // Its other work goes on: a turn, a command, its files.
  for (const op of ["brain.turn", "brain.steer", "exec", "fs.read", "browser.stop"]) {
    expect(() => stops.check(op, "ada")).not.toThrow();
  }
  expect(() => stops.check("desktop.act", "bob")).not.toThrow();
  expect(() => stops.check("desktop.act", undefined)).not.toThrow();
  now += COMPUTER_USE_STOP_MS;
  expect(() => stops.check("desktop.act", "ada")).not.toThrow();
  expect(stops.isStopped("ada")).toBe(false);
});

test("the gated ops are the ones that use the screen or a browser", () => {
  expect(gated("desktop.look")).toBe(true);
  expect(gated("browser.capture")).toBe(true);
  expect(gated("browser.warm")).toBe(false);
  expect(gated("desktop.session.start")).toBe(false);
});

test("the list: one row per agent using the screen or a browser lately, newest first, none stopped", () => {
  const now = 100_000;
  const jobs = [
    job("1", "ada", "computer", now - 5_000),
    job("2", "ada", "browser", now - 1_000),
    job("3", "bob", "browser", now - 3_000),
    job("4", "cyd", "computer", now - COMPUTER_USE_RECENT_MS - 1),
    job("5", "dan"),
    job("6", "eve", "computer", now - 2_000),
  ];
  expect(computerUseOf(jobs, now, (id) => id === "eve")).toEqual([
    { agentId: "ada", agentName: "ADA", using: ["browser", "computer"], usingAt: at(now - 1_000) },
    { agentId: "bob", agentName: "BOB", using: ["browser"], usingAt: at(now - 3_000) },
  ]);
});

test("releasing one agent lets go of the Mac's screen without holding back the others", () => {
  const mac = new MacDesktopManager({ platform: "darwin", available: () => ({ available: true }) });
  const claim = (agent: string) =>
    (mac as unknown as { claimSession(a: { id: string; name: string }): void }).claimSession({
      id: agent,
      name: agent,
    });
  claim("ada");
  expect(mac.activeSession?.agentId).toBe("ada");
  expect(mac.release("bob")).toBe(false);
  expect(mac.release("ada")).toBe(true);
  expect(mac.activeSession).toBeNull();
  // Unlike the Notch's stop, someone else may take the screen at once.
  expect(() => claim("bob")).not.toThrow();
  expect(mac.activeSession?.agentId).toBe("bob");
});
