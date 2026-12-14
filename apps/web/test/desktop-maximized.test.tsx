import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { readMaximized, WindowButtons } from "@/components/DesktopWindow";
import { createI18n } from "@/i18n";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-maximized");
});

describe("WindowButtons maximized state", () => {
  test("trusts main-process data-maximized=false even when outerWidth >= screen.availWidth (e.g. 1024x768)", () => {
    Object.defineProperty(window, "outerWidth", { value: 1024, configurable: true });
    Object.defineProperty(window, "outerHeight", { value: 720, configurable: true });
    Object.defineProperty(window.screen, "availWidth", { value: 1024, configurable: true });
    Object.defineProperty(window.screen, "availHeight", { value: 720, configurable: true });

    // Without main-process state, the heuristic guesses maximized.
    expect(readMaximized()).toBe(true);

    // With Electron's real state synced via data-maximized="false", it shows Maximize, not Restore.
    document.documentElement.setAttribute("data-maximized", "false");
    expect(readMaximized()).toBe(false);

    const i18n = createI18n("en");
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <WindowButtons />
      </I18nextProvider>,
    );
    const middle = container.querySelectorAll(".winbtns__btn")[1];
    expect(middle?.getAttribute("aria-label")).toBe("Maximize");

    // When the main process maximizes the window, the button updates to Restore immediately.
    act(() => {
      document.documentElement.setAttribute("data-maximized", "true");
      window.dispatchEvent(new Event("agentes:window-maximized"));
    });
    expect(middle?.getAttribute("aria-label")).toBe("Restore");
  });
});
