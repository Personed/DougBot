import { expect, test } from "bun:test";
import { RUNNER_COMMAND, TALOS_BUNDLE, talosNames } from "../../runner/names";

test("the runner's names come from its own file, which an update keeps", () => {
  expect(TALOS_BUNDLE).toBe("talos-runner.mjs");
  expect(talosNames("/home/talos/.talos-runner/talos-runner.mjs")).toBe(true);
  // Every runner installed before: its service, home and launcher keep their names.
  expect(talosNames("/home/agentes/.agentes-runner/agentes-runner.mjs")).toBe(false);
  expect(talosNames("/opt/agentes-runner/agentes-runner.mjs")).toBe(false);
  expect(talosNames("/$bunfs/root/agentes-runner")).toBe(false);
  expect(talosNames(undefined)).toBe(false);
  // Under the test runner, the earlier names.
  expect(RUNNER_COMMAND).toBe("agentes-runner");
});
