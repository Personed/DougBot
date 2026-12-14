import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { watchSight } from "@talos/ui";
import { focusManager } from "@tanstack/react-query";
import { bindPollingToSight } from "@/lib/sight-polling";

afterEach(() => {
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  document.hasFocus = () => true;
  focusManager.setFocused(undefined);
});

test("bindPollingToSight pauses TanStack focusManager outside present and restores it when present", () => {
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  document.hasFocus = () => true;

  const stopSight = watchSight(60_000);
  const stopBind = bindPollingToSight();
  expect(focusManager.isFocused()).toBe(true);

  window.dispatchEvent(new Event("blur"));
  document.hasFocus = () => false;
  window.dispatchEvent(new Event("blur"));
  expect(focusManager.isFocused()).toBe(false);

  document.hasFocus = () => true;
  window.dispatchEvent(new Event("focus"));
  expect(focusManager.isFocused()).toBe(true);

  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(focusManager.isFocused()).toBe(false);

  stopBind();
  stopSight();
});
